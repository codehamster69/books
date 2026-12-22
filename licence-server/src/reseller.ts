/**
 * Partners (resellers): apply, see their referral link, customers, unused
 * licences and commission, and give licences to customers.
 */
import type { Session } from './auth.js';
import { randomId } from './crypto.js';
import { Licence, audit, ensureUser, getReseller, rateLimit } from './db.js';
import { mails, sendMail } from './email.js';
import type { Env } from './env.js';
import {
  email as readEmail,
  GSTIN,
  HttpError,
  json,
  PHONE,
  readJson,
  text,
} from './http.js';
import { insertLicenceIf, makeLicence, publicLicence } from './licences.js';
import { indiaDate, term } from './pricing.js';

export async function apply(request: Request, env: Env, session: Session) {
  await rateLimit(env.DB, `apply:${session.user.id}`, 5, 86_400);
  const body = await readJson(request);
  const company = text(body, 'company', {
    min: 2,
    max: 120,
    label: 'Business name',
  });
  const gstin = text(body, 'gstin', {
    max: 15,
    pattern: GSTIN,
    label: 'GSTIN',
  }).toUpperCase();
  const phone = text(body, 'phone', {
    min: 10,
    max: 10,
    pattern: PHONE,
    label: 'Mobile number',
  });
  const payout = text(body, 'payout_details', {
    max: 300,
    label: 'Payout details',
  });
  const note = text(body, 'note', { max: 1000, label: 'About you' });
  const existing = await getReseller(env.DB, session.user.id);
  if (existing && existing.status !== 'rejected') {
    throw new HttpError(400, 'You have already applied.');
  }
  const code = randomId('', 8);
  await env.DB.prepare(
    `INSERT INTO resellers (user_id, code, status, company, gstin, phone, payout_details, note, created_at)
     VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET status = 'pending', company = excluded.company,
       gstin = excluded.gstin, phone = excluded.phone, payout_details = excluded.payout_details,
       note = excluded.note, decided_at = NULL`
  )
    .bind(
      session.user.id,
      code,
      company,
      gstin,
      phone,
      payout,
      note,
      Date.now()
    )
    .run();
  await audit(env.DB, session.user.email, 'reseller.apply', session.user.id);
  return json({ ok: true });
}

export async function updatePayout(
  request: Request,
  env: Env,
  session: Session
) {
  const body = await readJson(request);
  const payout = text(body, 'payout_details', {
    max: 300,
    label: 'Payout details',
  });
  await rateLimit(env.DB, `payout:${session.user.id}`, 5, 86_400);
  const before = await getReseller(env.DB, session.user.id);
  if (!before) {
    throw new HttpError(404, 'Apply to the partner programme first.');
  }
  await env.DB.prepare(
    'UPDATE resellers SET payout_details = ? WHERE user_id = ?'
  )
    .bind(payout, session.user.id)
    .run();
  // A trail, so a payout to changed details can always be traced.
  await audit(
    env.DB,
    session.user.email,
    'reseller.payout_changed',
    session.user.id,
    {
      from: before.payout_details,
      to: payout,
    }
  );
  return json({ ok: true });
}

async function requireApproved(env: Env, session: Session) {
  const r = await getReseller(env.DB, session.user.id);
  if (r?.status !== 'approved') {
    throw new HttpError(403, 'Your partner account is not active.');
  }
  return r;
}

/** Everything the partner dashboard shows. */
export async function dashboard(env: Env, session: Session) {
  const r = await getReseller(env.DB, session.user.id);
  if (!r) {
    return json({ reseller: null });
  }
  const id = session.user.id;
  const [credits, customers, commissions, totals] = await env.DB.batch([
    env.DB.prepare(
      'SELECT plan_name, months, COUNT(*) AS available FROM credits WHERE reseller_id = ? AND licence_id IS NULL GROUP BY plan_name, months'
    ).bind(id),
    env.DB.prepare(
      'SELECT * FROM licences WHERE reseller_id = ? ORDER BY created_at DESC LIMIT 500'
    ).bind(id),
    env.DB.prepare(
      `SELECT c.id, c.amount, c.status, c.payout_ref, c.created_at, c.paid_at, o.business_name, o.kind
       FROM commissions c JOIN orders o ON o.id = c.order_id
       WHERE c.reseller_id = ? ORDER BY c.created_at DESC LIMIT 500`
    ).bind(id),
    env.DB.prepare(
      'SELECT status, SUM(amount) AS amount, COUNT(*) AS count FROM commissions WHERE reseller_id = ? GROUP BY status'
    ).bind(id),
  ]);
  return json({
    reseller: {
      status: r.status,
      code: r.code,
      company: r.company,
      payout_details: r.payout_details,
      commission_pct: r.commission_pct,
      discount_pct: r.discount_pct,
      referral_url:
        r.status === 'approved' ? `${env.SITE_URL}/r/${r.code}` : null,
    },
    credits: credits.results,
    // Keys are shown only for licences the partner gave out themselves;
    // customers who bought through the referral link keep theirs private.
    customers:
      r.status === 'approved'
        ? (customers.results as unknown as Licence[]).map((l) => {
            const view = publicLicence(l);
            return l.source === 'reseller'
              ? view
              : { ...view, key: null, revoke_reason: '' };
          })
        : [],
    commissions: commissions.results,
    totals: totals.results,
  });
}

/**
 * POST /api/reseller/allocate { email, business_name, renew_licence_id? }
 * Uses one unused licence: signs a key for the customer, adds it to the
 * customer's account (made if needed) and emails it.
 */
export async function allocate(request: Request, env: Env, session: Session) {
  const r = await requireApproved(env, session);
  const body = await readJson(request);
  const customerEmail = readEmail(body);
  const business_name = text(body, 'business_name', {
    min: 2,
    max: 120,
    label: 'Business name',
  });
  const renewId =
    text(body, 'renew_licence_id', { max: 40, label: 'Licence' }) || null;

  const credit = await env.DB.prepare(
    'SELECT id, plan_name, months FROM credits WHERE reseller_id = ? AND licence_id IS NULL ORDER BY created_at LIMIT 1'
  )
    .bind(r.user_id)
    .first<{ id: string; plan_name: string; months: number }>();
  if (!credit) {
    throw new HttpError(400, 'You have no unused licences. Buy more first.');
  }

  let renewsExpiry: string | null = null;
  if (renewId) {
    const old = await env.DB.prepare('SELECT * FROM licences WHERE id = ?')
      .bind(renewId)
      .first<Licence>();
    if (!old || old.reseller_id !== r.user_id || old.revoked_at) {
      throw new HttpError(400, 'You can only renew licences you gave out.');
    }
    if (old.renewed_by) {
      throw new HttpError(
        400,
        'That licence has already been renewed; renew the newer key.'
      );
    }
    if (old.email !== customerEmail) {
      throw new HttpError(
        400,
        'A renewal goes to the same email as the old key.'
      );
    }
    renewsExpiry = old.expires_date;
  }

  const customer = await ensureUser(env.DB, customerEmail, {
    business_name,
    referred_by: r.user_id,
  });
  const now = Date.now();
  const t = term(indiaDate(now), credit.months, renewsExpiry);
  const licence = await makeLicence(env, {
    owner_id: customer.id,
    email: customerEmail,
    business_name,
    plan_name: credit.plan_name,
    issued_date: t.issued,
    expires_date: t.expires,
    source: 'reseller',
    order_id: null,
    reseller_id: r.user_id,
    renews_id: renewId,
    note: '',
  });
  // One transaction: the key is stored only if the credit is still unused,
  // then the credit is marked used by it. A parallel request loses cleanly.
  const statements = [
    insertLicenceIf(
      env.DB,
      licence,
      now,
      '(SELECT licence_id FROM credits WHERE id = ?) IS NULL',
      [credit.id]
    ),
    env.DB.prepare(
      'UPDATE credits SET licence_id = ?, allocated_at = ? WHERE id = ? AND licence_id IS NULL'
    ).bind(licence.id, now, credit.id),
  ];
  const guard = '(SELECT licence_id FROM credits WHERE id = ?) = ?';
  if (renewId) {
    statements.push(
      env.DB.prepare(
        `UPDATE licences SET renewed_by = ? WHERE id = ? AND renewed_by IS NULL AND ${guard}`
      ).bind(licence.id, renewId, credit.id, licence.id),
      // A renewal keeps any computer limit the admin set on the old key.
      env.DB.prepare(
        'UPDATE licences SET max_devices = (SELECT max_devices FROM licences WHERE id = ?) WHERE id = ?'
      ).bind(renewId, licence.id)
    );
  }
  await env.DB.batch(statements);
  const stored = await env.DB.prepare(
    'SELECT max_devices FROM licences WHERE id = ?'
  )
    .bind(licence.id)
    .first<{ max_devices: number }>();
  if (!stored) {
    throw new HttpError(
      409,
      'That licence was just used by another request. Please try again.'
    );
  }
  await audit(env.DB, session.user.email, 'reseller.allocate', licence.id, {
    credit: credit.id,
    customer: customerEmail,
  });
  await sendMail(env, mails.key(env, customerEmail, licence));
  return json({
    licence: publicLicence({
      ...licence,
      renewed_by: null,
      revoked_at: null,
      revoke_reason: '',
      max_devices: stored.max_devices,
      created_at: now,
    }),
  });
}
