/** Row types and small database helpers. */
import type { Db } from './sql.js';
import { randomId } from './crypto.js';
import { HttpError } from './http.js';

export interface User {
  id: string;
  email: string;
  name: string;
  phone: string;
  business_name: string;
  gstin: string;
  state_code: string;
  address: string;
  referred_by: string | null;
  created_at: number;
}

export interface Reseller {
  user_id: string;
  code: string;
  status: 'pending' | 'approved' | 'suspended' | 'rejected';
  company: string;
  gstin: string;
  phone: string;
  payout_details: string;
  note: string;
  commission_pct: number;
  discount_pct: number;
  created_at: number;
  decided_at: number | null;
}

export interface Order {
  id: string;
  user_id: string;
  kind: 'licence' | 'renewal' | 'credits';
  plan_id: string;
  plan_name: string;
  months: number;
  quantity: number;
  unit_price: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  renew_licence_id: string | null;
  referrer_id: string | null;
  email: string;
  business_name: string;
  gstin: string;
  state_code: string;
  phone: string;
  address: string;
  status: 'created' | 'paid' | 'cancelled';
  provider: string;
  provider_session: string;
  payment_ref: string;
  claim: string | null;
  invoice_no: string | null;
  seller_json: string;
  gst_rate: number | null;
  paid_at: number | null;
  created_at: number;
}

export interface Licence {
  id: string;
  key: string;
  key_hash: string;
  owner_id: string;
  email: string;
  business_name: string;
  plan_name: string;
  issued_date: string;
  expires_date: string | null;
  source: 'order' | 'reseller' | 'admin';
  order_id: string | null;
  reseller_id: string | null;
  renews_id: string | null;
  renewed_by: string | null;
  note: string;
  revoked_at: number | null;
  revoke_reason: string;
  max_devices: number;
  created_at: number;
}

export async function audit(
  db: Db,
  actor: string,
  action: string,
  target = '',
  detail: unknown = ''
) {
  await db
    .prepare(
      'INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(
      Date.now(),
      actor,
      action,
      target,
      typeof detail === 'string' ? detail : JSON.stringify(detail)
    )
    .run();
}

/**
 * Fixed-window rate limit. Throws 429 once `key` is used more than `max`
 * times within `windowSec`.
 */
export async function rateLimit(
  db: Db,
  key: string,
  max: number,
  windowSec: number,
  now = Date.now()
) {
  const cutoff = now - windowSec * 1000;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
       RETURNING count, window_start`
    )
    .bind(key, now, cutoff)
    .first<{ count: number; window_start: number }>();
  if ((row?.count ?? 0) > max) {
    throw tooMany(row!.window_start + windowSec * 1000 - now);
  }
}

/** 429 that says how long to wait, in whole minutes. */
export function tooMany(waitMs: number) {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  return new HttpError(
    429,
    `Too many attempts. Please try again in ${minutes} minute${
      minutes === 1 ? '' : 's'
    }.`,
    { retryAfter: minutes * 60 }
  );
}

/** Throws 429 if `key` has already been used `max` times in the window. */
export async function checkLimit(
  db: Db,
  key: string,
  max: number,
  windowSec: number,
  now = Date.now()
) {
  const row = await db
    .prepare(
      'SELECT count, window_start FROM rate_limits WHERE key = ? AND window_start > ?'
    )
    .bind(key, now - windowSec * 1000)
    .first<{ count: number; window_start: number }>();
  if (row && row.count >= max) {
    throw tooMany(row.window_start + windowSec * 1000 - now);
  }
}

export function getUserByEmail(db: Db, email: string) {
  return db
    .prepare('SELECT * FROM users WHERE email = ?')
    .bind(email)
    .first<User>();
}

/** The account for an email, creating it if needed. */
export async function ensureUser(
  db: Db,
  email: string,
  fields: { business_name?: string; referred_by?: string | null } = {}
): Promise<User> {
  await db
    .prepare(
      `INSERT INTO users (id, email, business_name, referred_by, created_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING`
    )
    .bind(
      randomId('U', 16),
      email,
      fields.business_name ?? '',
      fields.referred_by ?? null,
      Date.now()
    )
    .run();
  const user = await getUserByEmail(db, email);
  if (!user) {
    throw new Error(`Could not create the account for ${email}.`);
  }
  return user;
}

export function getReseller(db: Db, userId: string) {
  return db
    .prepare('SELECT * FROM resellers WHERE user_id = ?')
    .bind(userId)
    .first<Reseller>();
}
