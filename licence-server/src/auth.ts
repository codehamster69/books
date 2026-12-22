/**
 * Passwordless sign-in: a 6-digit code by email, then a session cookie.
 * Admins are the emails in ADMIN_EMAILS and, when ADMIN_TOTP_SECRET is set,
 * must also give the code from their authenticator app.
 *
 * Stored: only HMACs of codes and SHA-256 hashes of session tokens, so a
 * copy of the database cannot be used to sign in.
 */
import {
  checkTotp,
  hmacHex,
  randomCode,
  randomToken,
  sameText,
  sha256,
} from './crypto.js';
import {
  audit,
  checkLimit,
  ensureUser,
  getReseller,
  rateLimit,
  User,
} from './db.js';
import { sendMail, mails } from './email.js';
import { adminEmails, Env, isDev } from './env.js';
import {
  clientIp,
  email as readEmail,
  HttpError,
  json,
  rateKey,
  readJson,
  text,
} from './http.js';

const CODE_TTL = 10 * 60_000;
const CODE_ATTEMPTS = 5;
const SESSION_TTL = 30 * 86_400_000;
const ADMIN_SESSION_TTL = 12 * 3_600_000;
const REF_COOKIE = 'ledra_ref';
/** Wrong codes an hour from one network, and from everyone, per email. */
const MAX_FAILS_PER_HOUR = 10;
const MAX_FAILS_TOTAL = 60;

export interface Session {
  user: User;
  isAdmin: boolean;
  tokenHash: string;
}

function cookieName(url: URL) {
  return url.protocol === 'https:' ? '__Host-ledra_session' : 'ledra_session';
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      return v.join('=');
    }
  }
  return undefined;
}

function sessionCookie(url: URL, token: string, maxAgeSec: number) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${cookieName(
    url
  )}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

const codeHash = (env: Env, email: string, code: string) =>
  hmacHex(`${email}:${code}`, env.SESSION_SECRET);

/** POST /api/auth/start { email } -> emails a code. */
export async function startSignIn(request: Request, env: Env, url: URL) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    throw new Error('SESSION_SECRET must be set (32+ characters).');
  }
  const body = await readJson(request);
  const email = readEmail(body);
  const now = Date.now();
  // An office behind one IP gets more.
  const net = rateKey(clientIp(request));
  await rateLimit(env.DB, `code-ip:${net}`, 30, 3600, now);
  // A whole day's cap too, so one network can't use up the mail quota.
  await rateLimit(env.DB, `code-ip-day:${net}`, 100, 86_400, now);
  // Counted per network, so a stranger can't lock the owner of an email
  // out by asking for codes; the total still protects their inbox.
  await rateLimit(env.DB, `code-email:${email}:${net}`, 5, 900, now);
  await rateLimit(env.DB, `code-email:${email}`, 20, 900, now);

  const code = randomCode();
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM login_codes WHERE email = ? OR expires_at < ?'
    ).bind(email, now),
    env.DB.prepare(
      'INSERT INTO login_codes (email, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?)'
    ).bind(email, await codeHash(env, email, code), now + CODE_TTL, now),
  ]);
  await sendMail(env, mails.code(env, email, code));
  // The same answer whether or not an account exists.
  return json({ ok: true, ...(isDev(env, url) ? { devCode: code } : {}) });
}

/** POST /api/auth/verify { email, code, totp? } -> session cookie. */
export async function verifySignIn(request: Request, env: Env, url: URL) {
  const body = await readJson(request);
  const email = readEmail(body);
  const code = text(body, 'code', {
    min: 6,
    max: 6,
    pattern: /^\d{6}$/,
    label: 'Code',
  });
  const now = Date.now();
  await rateLimit(
    env.DB,
    `verify-ip:${rateKey(clientIp(request))}`,
    60,
    3600,
    now
  );
  // Wrong guesses count per email across codes, so asking for new codes
  // doesn't give an attacker more tries.
  // Per network first: a stranger's wrong guesses don't lock the owner out.
  const failKeys: [string, number][] = [
    [`verify-fail:${email}:${rateKey(clientIp(request))}`, MAX_FAILS_PER_HOUR],
    [`verify-fail:${email}`, MAX_FAILS_TOTAL],
  ];
  for (const [key, max] of failKeys) {
    await checkLimit(env.DB, key, max, 3600, now);
  }
  const countFail = async () => {
    for (const [key] of failKeys) {
      await rateLimit(env.DB, key, 1e9, 3600, now);
    }
  };

  // Use up one attempt atomically before checking, so parallel guesses
  // cannot get more than CODE_ATTEMPTS tries at a code.
  const row = await env.DB.prepare(
    `UPDATE login_codes SET attempts = attempts + 1
     WHERE id = (SELECT id FROM login_codes WHERE email = ?1 AND expires_at > ?2 ORDER BY id DESC LIMIT 1)
       AND attempts < ?3
     RETURNING id, code_hash`
  )
    .bind(email, now, CODE_ATTEMPTS)
    .first<{ id: number; code_hash: string }>();
  const wrong = new HttpError(
    400,
    'That code is wrong or has expired. Ask for a new one.'
  );
  if (!row || !sameText(row.code_hash, await codeHash(env, email, code))) {
    await countFail();
    throw wrong;
  }

  const isAdmin = adminEmails(env).includes(email);
  if (isAdmin && !env.ADMIN_TOTP_SECRET && !isDev(env, url)) {
    // Fail closed: the admin console never runs on an email code alone.
    await audit(env.DB, email, 'admin.no_totp_configured');
    throw new HttpError(
      403,
      'Admin sign-in needs ADMIN_TOTP_SECRET to be set on the server.'
    );
  }
  if (isAdmin && env.ADMIN_TOTP_SECRET) {
    const totp = typeof body.totp === 'string' ? body.totp.trim() : '';
    if (!totp) {
      // Give the attempt back: the email code was right.
      await env.DB.prepare(
        'UPDATE login_codes SET attempts = attempts - 1 WHERE id = ?'
      )
        .bind(row.id)
        .run();
      throw new HttpError(401, 'Enter the code from your authenticator app.', {
        needTotp: true,
      });
    }
    const step = await checkTotp(env.ADMIN_TOTP_SECRET, totp, now);
    // Each authenticator code works once: it must be newer than the last.
    const used =
      step < 0
        ? null
        : await env.DB.prepare(
            `INSERT INTO counters (name, value) VALUES (?1, ?2)
       ON CONFLICT (name) DO UPDATE SET value = ?2 WHERE value < ?2
       RETURNING value`
          )
            .bind(`totp:${email}`, step)
            .first<{ value: number }>();
    if (!used) {
      await audit(env.DB, email, 'admin.totp_failed');
      await countFail();
      throw new HttpError(401, 'The authenticator code is wrong.', {
        needTotp: true,
      });
    }
  }

  // Single use: delete before issuing the session.
  const deleted = await env.DB.prepare('DELETE FROM login_codes WHERE id = ?')
    .bind(row.id)
    .run();
  if (!deleted.meta.changes) {
    throw wrong;
  }

  const user = await accountFor(request, env, email);

  const token = randomToken();
  const ttl = isAdmin ? ADMIN_SESSION_TTL : SESSION_TTL;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare(
      'INSERT INTO sessions (token_hash, user_id, is_admin, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
    ).bind(await sha256(token), user.id, isAdmin ? 1 : 0, now + ttl, now),
  ]);
  if (isAdmin) {
    await audit(env.DB, email, 'admin.sign_in', '', { ip: clientIp(request) });
  }
  return json({ ok: true, isAdmin }, 200, {
    'Set-Cookie': sessionCookie(url, token, Math.floor(ttl / 1000)),
  });
}

export async function signOut(request: Request, env: Env, url: URL) {
  const token = readCookie(request, cookieName(url));
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(await sha256(token))
      .run();
  }
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(url, '', 0) });
}

export async function getSession(
  request: Request,
  env: Env,
  url: URL
): Promise<Session | null> {
  const token = readCookie(request, cookieName(url));
  if (!token || !/^[0-9a-f]{64}$/.test(token)) {
    return null;
  }
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT s.is_admin, u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  )
    .bind(tokenHash, Date.now())
    .first<User & { is_admin: number }>();
  if (!row) {
    return null;
  }
  const { is_admin, ...user } = row;
  // Removing an email from ADMIN_EMAILS takes effect at once.
  const isAdmin = is_admin === 1 && adminEmails(env).includes(user.email);
  return { user, isAdmin, tokenHash };
}

export async function requireSession(request: Request, env: Env, url: URL) {
  const session = await getSession(request, env, url);
  if (!session) {
    throw new HttpError(401, 'Please sign in.');
  }
  return session;
}

export async function requireAdmin(request: Request, env: Env, url: URL) {
  const session = await requireSession(request, env, url);
  if (!session.isAdmin) {
    throw new HttpError(403, 'Admins only.');
  }
  return session;
}

/**
 * The account for an email (made if needed), crediting the partner whose
 * referral link this browser came through, if it has none yet.
 */
export async function accountFor(
  request: Request,
  env: Env,
  email: string,
  /** The caller proved they own the email (signed in with its code). */
  verified = true
): Promise<User> {
  const referred = await referrerFromCookie(request, env);
  const user = await ensureUser(env.DB, email, { referred_by: referred });
  // An unverified buyer only credits a partner on an account made just now;
  // nobody can attach a stranger's existing account to their own link.
  if (verified && !user.referred_by && referred && referred !== user.id) {
    await env.DB.prepare(
      'UPDATE users SET referred_by = ? WHERE id = ? AND referred_by IS NULL'
    )
      .bind(referred, user.id)
      .run();
    return { ...user, referred_by: referred };
  }
  return user;
}

// ---------- referral links ----------

/** GET /r/<code>: remember the reseller for 60 days, then show pricing. */
export async function referralLink(env: Env, url: URL, code: string) {
  const reseller = await env.DB.prepare(
    "SELECT user_id FROM resellers WHERE code = ? AND status = 'approved'"
  )
    .bind(code.toUpperCase())
    .first<{ user_id: string }>();
  const headers = new Headers({
    Location: '/pricing',
    'Cache-Control': 'no-store',
  });
  if (reseller) {
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    headers.set(
      'Set-Cookie',
      `${REF_COOKIE}=${code.toUpperCase()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
        60 * 86_400
      }${secure}`
    );
  }
  return new Response(null, { status: 302, headers });
}

async function referrerFromCookie(
  request: Request,
  env: Env
): Promise<string | null> {
  const code = readCookie(request, REF_COOKIE);
  if (!code || !/^[A-Z0-9]{4,20}$/.test(code)) {
    return null;
  }
  const row = await env.DB.prepare(
    "SELECT user_id FROM resellers WHERE code = ? AND status = 'approved'"
  )
    .bind(code)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/** Whether the user is an approved reseller (for the account page). */
export async function roleInfo(env: Env, session: Session) {
  const reseller = await getReseller(env.DB, session.user.id);
  return { isAdmin: session.isAdmin, reseller: reseller?.status ?? null };
}
