/** Customer self-service: profile, keys, devices, orders, invoices. */
import { roleInfo, Session } from './auth.js';
import type { Licence, Order } from './db.js';
import type { Env } from './env.js';
import { GSTIN, HttpError, html, json, PHONE, readJson, text } from './http.js';
import { invoiceHtml } from './invoice.js';
import { publicLicence } from './licences.js';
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
  const devices = results.length
    ? (
        await env.DB.prepare(
          `SELECT licence_id, machine, name, app_version, first_seen, last_seen FROM devices
           WHERE hidden_at IS NULL
             AND licence_id IN (SELECT id FROM licences WHERE owner_id = ?)
           ORDER BY last_seen DESC LIMIT 1000`
        )
          .bind(session.user.id)
          .all<{ licence_id: string }>()
      ).results
    : [];
  return json({
    licences: results.map((l) => ({
      ...publicLicence(l),
      devices: devices.filter((d) => d.licence_id === l.id),
    })),
  });
}

export async function hideDevice(request: Request, env: Env, session: Session) {
  const body = await readJson(request);
  const licence = text(body, 'licence_id', { min: 6, max: 40 });
  const machine = text(body, 'machine', { min: 16, max: 64 });
  const result = await env.DB.prepare(
    `UPDATE devices SET hidden_at = ? WHERE licence_id = ? AND machine = ?
     AND licence_id IN (SELECT id FROM licences WHERE owner_id = ?)`
  )
    .bind(Date.now(), licence, machine, session.user.id)
    .run();
  if (!result.meta.changes) {
    throw new HttpError(404, 'No such device.');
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
