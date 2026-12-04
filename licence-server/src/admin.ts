/** Admin console: sales, keys, partners, payouts, audit trail. */
import type { Session } from './auth.js';
import { randomId } from './crypto.js';
import { audit, ensureUser, Licence, Reseller, User } from './db.js';
import { mails, sendMail } from './email.js';
import type { Env } from './env.js';
import {
  email as readEmail,
  HttpError,
  int,
  json,
  num,
  readJson,
  text,
} from './http.js';
import {
  DEFAULT_MAX_DEVICES,
  keyFamily,
  SEAT_DAYS,
  insertLicence,
  makeLicence,
  publicLicence,
} from './licences.js';
import { findPlan, indiaDate, term } from './pricing.js';

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function summary(env: Env) {
  const now = Date.now();
  const today = indiaDate(now);
  const fyStart = `${
    Number(today.slice(5, 7)) >= 4
      ? today.slice(0, 4)
      : Number(today.slice(0, 4)) - 1
  }-04-01`;
  const fyStartMs = Date.parse(`${fyStart}T00:00:00+05:30`);
  const monthStartMs = Date.parse(`${today.slice(0, 7)}-01T00:00:00+05:30`);
  const [sales, licences, partners, payouts, soon] = await env.DB.batch([
    env.DB.prepare(
      `SELECT
         SUM(CASE WHEN paid_at >= ?1 THEN total ELSE 0 END) AS month_total,
         SUM(CASE WHEN paid_at >= ?2 THEN total ELSE 0 END) AS fy_total,
         SUM(CASE WHEN paid_at >= ?2 THEN cgst + sgst + igst ELSE 0 END) AS fy_gst,
         COUNT(*) AS orders
       FROM orders WHERE status = 'paid'`
    ).bind(monthStartMs, fyStartMs),
    env.DB.prepare(
      `SELECT COUNT(*) AS total,
         SUM(CASE WHEN revoked_at IS NULL AND renewed_by IS NULL AND (expires_date IS NULL OR expires_date >= ?) THEN 1 ELSE 0 END) AS active
       FROM licences`
    ).bind(today),
    env.DB.prepare(
      'SELECT status, COUNT(*) AS count FROM resellers GROUP BY status'
    ),
    env.DB.prepare(
      "SELECT SUM(amount) AS amount, COUNT(*) AS count FROM commissions WHERE status = 'pending'"
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM licences WHERE revoked_at IS NULL AND renewed_by IS NULL
       AND expires_date BETWEEN ? AND date(?, '+30 days')`
    ).bind(today, today),
  ]);
  return json({
    sales: sales.results[0],
    licences: licences.results[0],
    partners: partners.results,
    pending_commission: payouts.results[0],
    expiring_30_days: (soon.results[0] as { count: number }).count,
    fy_start: fyStart,
  });
}

export async function listOrders(env: Env, url: URL) {
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const status = url.searchParams.get('status') ?? 'paid';
  const { results } = await env.DB.prepare(
    `SELECT id, kind, plan_name, quantity, total, cgst, sgst, igst, status, invoice_no, email, business_name,
       gstin, state_code, payment_ref, referrer_id, created_at, paid_at FROM orders
     WHERE (?1 = 'all' OR status = ?1)
       AND (?2 = '' OR email LIKE ?3 ESCAPE '\\' OR business_name LIKE ?3 ESCAPE '\\' OR id = ?2 OR invoice_no = ?2)
     ORDER BY created_at DESC LIMIT 200`
  )
    .bind(status, q, like(q))
    .all();
  return json({ orders: results });
}

const DAY_MS = 86_400_000;

export async function listLicences(env: Env, url: URL) {
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const { results } = await env.DB.prepare(
    `SELECT l.*, (SELECT COUNT(*) FROM devices d WHERE d.licence_id = l.id) AS device_count
     FROM licences l
     WHERE ?1 = '' OR l.email LIKE ?2 ESCAPE '\\' OR l.business_name LIKE ?2 ESCAPE '\\' OR l.id = ?1 OR l.order_id = ?1
     ORDER BY l.created_at DESC LIMIT 200`
  )
    .bind(q, like(q))
    .all<Licence & { device_count: number }>();
  return json({
    licences: results.map((l) => ({
      ...publicLicence(l),
      order_id: l.order_id,
      reseller_id: l.reseller_id,
      note: l.note,
      device_count: l.device_count,
    })),
  });
}

export async function licenceDevices(env: Env, id: string) {
  const since = Date.now() - SEAT_DAYS * DAY_MS;
  const { results } = await env.DB.prepare(
    `SELECT machine, name, app_version, first_seen, last_seen, hidden_at,
       (hidden_at IS NULL AND last_seen > ?) AS active
     FROM devices WHERE licence_id = ? ORDER BY last_seen DESC`
  )
    .bind(since, id)
    .all<Record<string, unknown>>();
  return json({
    devices: results.map((d) => ({ ...d, active: !!d.active })),
  });
}

/** Frees a computer's seat; unlike customers, the admin has no monthly cap. */
export async function removeDevice(
  request: Request,
  env: Env,
  session: Session,
  id: string
) {
  const body = await readJson(request);
  const machine = text(body, 'machine', {
    min: 16,
    max: 64,
    label: 'Computer',
  });
  const now = Date.now();
  const res = await env.DB.prepare(
    `UPDATE devices SET hidden_at = ? WHERE machine = ? AND hidden_at IS NULL
     AND licence_id IN (SELECT value FROM json_each(?))`
  )
    .bind(now, machine, JSON.stringify(await keyFamily(env.DB, id)))
    .run();
  if (!res.meta.changes) {
    throw new HttpError(404, 'No such computer on this key.');
  }
  await env.DB.prepare(
    "INSERT INTO device_removals (licence_id, machine, by, at) VALUES (?, ?, 'admin', ?)"
  )
    .bind(id, machine, now)
    .run();
  await audit(env.DB, session.user.email, 'device.remove', id, { machine });
  return json({ ok: true });
}

/** How many computers a key may be active on at once. */
export async function setDeviceLimit(
  request: Request,
  env: Env,
  session: Session,
  id: string
) {
  const body = await readJson(request);
  const max = Number(body.max_devices);
  if (!Number.isInteger(max) || max < 1 || max > 100) {
    throw new HttpError(
      400,
      'The computer limit must be a whole number from 1 to 100.'
    );
  }
  const res = await env.DB.prepare(
    'UPDATE licences SET max_devices = ? WHERE id = ?'
  )
    .bind(max, id)
    .run();
  if (!res.meta.changes) {
    throw new HttpError(404, 'No such licence.');
  }
  await audit(env.DB, session.user.email, 'licence.limit', id, {
    max_devices: max,
  });
  return json({ ok: true, max_devices: max });
}

/** Hand-made key: offline payments, free keys, replacements. */
export async function issue(request: Request, env: Env, session: Session) {
  const body = await readJson(request);
  const customerEmail = readEmail(body);
  const business_name = text(body, 'business_name', {
    min: 2,
    max: 120,
    label: 'Business name',
  });
  const plan = findPlan(
    env,
    text(body, 'plan_id', { min: 1, max: 40, label: 'Plan' })
  );
  if (!plan) {
    throw new HttpError(400, 'No such plan.');
  }
  const note = text(body, 'note', { min: 3, max: 300, label: 'Reason' });
  const expiresOverride = text(body, 'expires_date', {
    max: 10,
    pattern: /^\d{4}-\d{2}-\d{2}$/,
    label: 'End date',
  });
  const customer = await ensureUser(env.DB, customerEmail, { business_name });
  const now = Date.now();
  const t = term(indiaDate(now), plan.months);
  const licence = await makeLicence(env, {
    owner_id: customer.id,
    email: customerEmail,
    business_name,
    plan_name: plan.name,
    issued_date: t.issued,
    expires_date: expiresOverride || t.expires,
    source: 'admin',
    order_id: null,
    reseller_id: null,
    renews_id: null,
    note,
  });
  await insertLicence(env.DB, licence, now).run();
  await audit(env.DB, session.user.email, 'licence.issue', licence.id, {
    email: customerEmail,
    note,
  });
  if (body.send_email !== false) {
    await sendMail(env, mails.key(env, customerEmail, licence));
  }
  return json({
    licence: {
      ...publicLicence({
        ...licence,
        renewed_by: null,
        revoked_at: null,
        revoke_reason: '',
        max_devices: DEFAULT_MAX_DEVICES,
        created_at: now,
      }),
    },
  });
}

/** Withdraw a key (refund, chargeback, misuse). Voids unpaid commission. */
export async function revoke(
  request: Request,
  env: Env,
  session: Session,
  id: string
) {
  const body = await readJson(request);
  const reason = text(body, 'reason', { min: 3, max: 300, label: 'Reason' });
  const now = Date.now();
  const [res] = await env.DB.batch([
    env.DB.prepare(
      'UPDATE licences SET revoked_at = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL'
    ).bind(now, reason, id),
    env.DB.prepare(
      `UPDATE commissions SET status = 'void' WHERE status = 'pending'
       AND order_id = (SELECT order_id FROM licences WHERE id = ?)`
    ).bind(id),
  ]);
  if (!res.meta.changes) {
    throw new HttpError(404, 'No such active licence.');
  }
  await audit(env.DB, session.user.email, 'licence.revoke', id, reason);
  return json({ ok: true });
}

export async function unrevoke(env: Env, session: Session, id: string) {
  const res = await env.DB.prepare(
    "UPDATE licences SET revoked_at = NULL, revoke_reason = '' WHERE id = ? AND revoked_at IS NOT NULL"
  )
    .bind(id)
    .run();
  if (!res.meta.changes) {
    throw new HttpError(404, 'No such withdrawn licence.');
  }
  await audit(env.DB, session.user.email, 'licence.unrevoke', id);
  return json({ ok: true });
}

/** Email a licence key to its owner again (e.g. the first email failed). */
export async function resendKey(env: Env, session: Session, id: string) {
  const l = await env.DB.prepare('SELECT * FROM licences WHERE id = ?')
    .bind(id)
    .first<Licence>();
  if (!l || l.revoked_at) {
    throw new HttpError(404, 'No such active licence.');
  }
  const sent = await sendMail(env, mails.key(env, l.email, l));
  if (!sent) {
    throw new HttpError(
      502,
      'The email could not be sent. Copy the key and send it yourself.'
    );
  }
  await audit(env.DB, session.user.email, 'licence.resend', id, {
    email: l.email,
  });
  return json({ ok: true, email: l.email });
}

export async function listResellers(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT r.*, u.email,
       (SELECT COUNT(*) FROM credits c WHERE c.reseller_id = r.user_id AND c.licence_id IS NULL) AS unused,
       (SELECT COUNT(*) FROM licences l WHERE l.reseller_id = r.user_id) AS customers,
       (SELECT COALESCE(SUM(amount), 0) FROM commissions k WHERE k.reseller_id = r.user_id AND k.status = 'pending') AS owed
     FROM resellers r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC`
  ).all<Reseller & User>();
  return json({ resellers: results });
}

export async function updateReseller(
  request: Request,
  env: Env,
  session: Session,
  userId: string
) {
  const body = await readJson(request);
  const status = body.status;
  if (
    status !== 'approved' &&
    status !== 'suspended' &&
    status !== 'rejected' &&
    status !== 'pending'
  ) {
    throw new HttpError(400, 'Choose a status.');
  }
  const commissionPct = num(body, 'commission_pct', 0, 50);
  const discountPct = num(body, 'discount_pct', 0, 60);
  const before = await env.DB.prepare(
    'SELECT r.status, u.email FROM resellers r JOIN users u ON u.id = r.user_id WHERE r.user_id = ?'
  )
    .bind(userId)
    .first<{ status: string; email: string }>();
  if (!before) {
    throw new HttpError(404, 'No such partner.');
  }
  await env.DB.prepare(
    'UPDATE resellers SET status = ?, commission_pct = ?, discount_pct = ?, decided_at = ? WHERE user_id = ?'
  )
    .bind(status, commissionPct, discountPct, Date.now(), userId)
    .run();
  await audit(env.DB, session.user.email, 'reseller.update', userId, {
    from: before.status,
    status,
    commissionPct,
    discountPct,
  });
  if (
    before.status !== status &&
    (status === 'approved' || status === 'rejected')
  ) {
    await sendMail(
      env,
      mails.resellerDecision(env, before.email, status === 'approved')
    );
  }
  return json({ ok: true });
}

/** Free or demo licences for a partner. */
export async function grantCredits(
  request: Request,
  env: Env,
  session: Session,
  userId: string
) {
  const body = await readJson(request);
  const quantity = int(body, 'quantity', 1, 100);
  const plan = findPlan(
    env,
    text(body, 'plan_id', { min: 1, max: 40, label: 'Plan' })
  );
  const note = text(body, 'note', { min: 3, max: 300, label: 'Reason' });
  if (!plan) {
    throw new HttpError(400, 'No such plan.');
  }
  const r = await env.DB.prepare(
    "SELECT user_id FROM resellers WHERE user_id = ? AND status = 'approved'"
  )
    .bind(userId)
    .first();
  if (!r) {
    throw new HttpError(400, 'Only approved partners can receive licences.');
  }
  const now = Date.now();
  await env.DB.batch(
    Array.from({ length: quantity }, () =>
      env.DB.prepare(
        'INSERT INTO credits (id, reseller_id, plan_name, months, note, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(randomId('C', 14), userId, plan.name, plan.months, note, now)
    )
  );
  await audit(env.DB, session.user.email, 'credits.grant', userId, {
    quantity,
    plan: plan.id,
    note,
  });
  return json({ ok: true });
}

export async function listCommissions(env: Env, url: URL) {
  const status = url.searchParams.get('status') ?? 'pending';
  const { results } = await env.DB.prepare(
    `SELECT k.*, u.email AS reseller_email, r.company, r.payout_details, o.business_name, o.invoice_no
     FROM commissions k JOIN users u ON u.id = k.reseller_id JOIN resellers r ON r.user_id = k.reseller_id
     JOIN orders o ON o.id = k.order_id
     WHERE ?1 = 'all' OR k.status = ?1 ORDER BY k.created_at DESC LIMIT 500`
  )
    .bind(status)
    .all();
  return json({ commissions: results });
}

/** Mark commissions paid after sending the money (UPI/bank) yourself. */
export async function payCommissions(
  request: Request,
  env: Env,
  session: Session
) {
  const body = await readJson(request);
  const ids = body.ids;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 200 ||
    !ids.every((i) => typeof i === 'string')
  ) {
    throw new HttpError(400, 'Choose the commissions to mark paid.');
  }
  const ref = text(body, 'payout_ref', {
    min: 3,
    max: 100,
    label: 'Payment reference',
  });
  const now = Date.now();
  const results = await env.DB.batch(
    (ids as string[]).map((id) =>
      env.DB.prepare(
        "UPDATE commissions SET status = 'paid', payout_ref = ?, paid_at = ? WHERE id = ? AND status = 'pending'"
      ).bind(ref, now, id)
    )
  );
  const changed = results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  await audit(env.DB, session.user.email, 'commission.paid', ref, {
    ids,
    changed,
  });
  return json({ ok: true, changed });
}

export async function listAudit(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM audit ORDER BY id DESC LIMIT 300'
  ).all();
  return json({ audit: results });
}
