/** Customer self-service: profile, keys, devices, orders, invoices. */
import { roleInfo, Session } from './auth.js';
import type { Licence, Order } from './db.js';
import type { Env } from './env.js';
import { GSTIN, HttpError, html, json, PHONE, readJson, text } from './http.js';
import { invoiceHtml } from './invoice.js';
import {
  keyFamily,
  publicLicence,
  REMOVALS_PER_MONTH,
  SEAT_DAYS,
} from './licences.js';

const DAY_MS = 86_400_000;
import { publicOrder } from './orders.js';
import { gstRate, plans, STATES } from './pricing.js';

export async function me(env: Env, session: Session) {
  const u = session.user;
  return json({
    user: {
      email: u.email,
      name: u.name,
      phone: u.phone,
      business_name: u.business_name,
      gstin: u.gstin,
      state_code: u.state_code,
      address: u.address,
    },
    ...(await roleInfo(env, session)),
  });
}

export async function updateMe(request: Request, env: Env, session: Session) {
  const body = await readJson(request);
  const name = text(body, 'name', { max: 100, label: 'Name' });
  const phone = text(body, 'phone', {
    max: 10,
    pattern: PHONE,
    label: 'Mobile number',
  });
  const business_name = text(body, 'business_name', {
    max: 120,
    label: 'Business name',
  });
  const gstin = text(body, 'gstin', {
    max: 15,
    pattern: GSTIN,
    label: 'GSTIN',
  }).toUpperCase();
  const state_code = text(body, 'state_code', { max: 2, label: 'State' });
  if (state_code && !STATES[state_code]) {
    throw new HttpError(400, 'Choose your state.');
  }
  const address = text(body, 'address', { max: 300, label: 'Address' });
  await env.DB.prepare(
    'UPDATE users SET name = ?, phone = ?, business_name = ?, gstin = ?, state_code = ?, address = ? WHERE id = ?'
  )
    .bind(
      name,
      phone,
      business_name,
      gstin,
      state_code,
      address,
      session.user.id
    )
    .run();
  return json({ ok: true });
}

/** Keys the person owns, each with the computers that use it. */
export async function myLicences(env: Env, session: Session) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM licences WHERE owner_id = ? ORDER BY created_at DESC'
  )
    .bind(session.user.id)
    .all<Licence>();
  const since = Date.now() - SEAT_DAYS * DAY_MS;
  const [devices, removals] = results.length
    ? await env.DB.batch<Record<string, unknown>>([
        env.DB.prepare(
          `SELECT licence_id, machine, name, app_version, first_seen, last_seen,
             last_seen > ?2 AS active
           FROM devices
           WHERE hidden_at IS NULL
             AND licence_id IN (SELECT id FROM licences WHERE owner_id = ?1)
           ORDER BY last_seen DESC LIMIT 1000`
        ).bind(session.user.id, since),
        env.DB.prepare(
          `SELECT licence_id, COUNT(*) AS n FROM device_removals
           WHERE by = 'customer' AND at > ?2
             AND licence_id IN (SELECT id FROM licences WHERE owner_id = ?1)
           GROUP BY licence_id`
        ).bind(session.user.id, since),
      ])
    : [{ results: [] }, { results: [] }];
  return json({
    licences: results.map((l) => {
      const mine = devices.results
        .filter((d) => d.licence_id === l.id)
        .map((d) => ({ ...d, active: !!d.active }));
      // Removals count across a key and its renewals.
      const kin = new Set([l.id, l.renews_id, l.renewed_by]);
      const used = removals.results
        .filter((r) => kin.has(r.licence_id as string))
        .reduce((n, r) => n + Number(r.n ?? 0), 0);
      return {
        ...publicLicence(l),
        devices: mine,
        devices_active: mine.filter((d) => d.active).length,
        removals_left: Math.max(0, REMOVALS_PER_MONTH - used),
      };
    }),
  });
}

/**
 * Frees a computer's seat so the key can be used on another one. Customers
 * get REMOVALS_PER_MONTH removals per key in SEAT_DAYS, so one key can't be
 * passed around; the admin can remove more.
 */
export async function removeDevice(
  request: Request,
  env: Env,
  session: Session
) {
  const body = await readJson(request);
  const licence = text(body, 'licence_id', { min: 6, max: 40 });
  const machine = text(body, 'machine', { min: 16, max: 64 });
  const now = Date.now();
  const owned = await env.DB.prepare(
    `SELECT d.hidden_at FROM devices d JOIN licences l ON l.id = d.licence_id
     WHERE d.licence_id = ? AND d.machine = ? AND l.owner_id = ?`
  )
    .bind(licence, machine, session.user.id)
    .first<{ hidden_at: number | null }>();
  if (!owned) {
    throw new HttpError(404, 'No such computer.');
  }
  if (owned.hidden_at) {
    return json({ ok: true });
  }
  const since = now - SEAT_DAYS * DAY_MS;
  // The computer leaves the key and its renewals, and the monthly cap
  // counts removals across them too.
  const family = JSON.stringify(await keyFamily(env.DB, licence));
  const [, removed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE devices SET hidden_at = ?1
       WHERE licence_id IN (SELECT value FROM json_each(?2)) AND machine = ?3
       AND hidden_at IS NULL
       AND (SELECT COUNT(*) FROM device_removals
            WHERE licence_id IN (SELECT value FROM json_each(?2))
            AND by = 'customer' AND at > ?4) < ?5`
    ).bind(now, family, machine, since, REMOVALS_PER_MONTH),
    env.DB.prepare(
      `INSERT INTO device_removals (licence_id, machine, by, at)
       SELECT ?, ?, 'customer', ? WHERE changes() > 0`
    ).bind(licence, machine, now),
  ]);
  if (!removed.meta.changes) {
    throw new HttpError(
      429,
      `You can remove up to ${REMOVALS_PER_MONTH} computers from a key each month. Write to support if you need to move more.`
    );
  }
  return json({ ok: true });
}

export async function myOrders(env: Env, session: Session) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM orders WHERE user_id = ? AND status = 'paid' ORDER BY created_at DESC"
  )
    .bind(session.user.id)
    .all<Order>();
  return json({ orders: results.map(publicOrder) });
}

/** GET /invoice/<order id>: the buyer or an admin. */
export async function invoice(env: Env, session: Session, orderId: string) {
  const order = await env.DB.prepare(
    "SELECT * FROM orders WHERE id = ? AND status = 'paid'"
  )
    .bind(orderId)
    .first<Order>();
  if (!order || (order.user_id !== session.user.id && !session.isAdmin)) {
    return html('<p>Invoice not found.</p>', 404);
  }
  return html(invoiceHtml(env, order));
}

/** Public: plans with prices, for the pricing and buy pages. */
export function listPlans(env: Env) {
  return json({
    plans: plans(env).map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      months: p.months,
    })),
    gst_rate: gstRate(env),
    states: STATES,
  });
}
