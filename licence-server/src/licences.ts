/**
 * Making licence keys. Keys are signed with the same code the app verifies
 * with (utils/licence), so a key from here is exactly what the app accepts.
 */
import type { Db } from './sql.js';
import { hashKey, LicencePayload, signLicence } from './licence-lib.js';
import { importPrivateKey, randomId } from './crypto.js';
import type { Licence } from './db.js';
import type { Env } from './env.js';

/** Computers a key may be active on at once, unless the admin sets more. */
export const DEFAULT_MAX_DEVICES = 3;
/**
 * A computer keeps its seat this long after its last check-in. The app
 * stops trusting its own seat after the same time offline, so an older
 * seat is free for another computer.
 */
export const SEAT_DAYS = 30;
/** Computers a customer may remove from one key in SEAT_DAYS. */
export const REMOVALS_PER_MONTH = 3;

/**
 * A key and its renewals (each renewal is a new key with renews_id set):
 * they share one set of seats, so an old key that hasn't ended yet can't
 * add computers beyond the limit next to its renewal.
 */
export async function keyFamily(db: Db, id: string): Promise<string[]> {
  const ids = new Set<string>([id]);
  let back: string | null = id;
  for (let i = 0; back && i < 50; i++) {
    const row: { renews_id: string | null } | null = await db
      .prepare('SELECT renews_id FROM licences WHERE id = ?')
      .bind(back)
      .first();
    back = row?.renews_id ?? null;
    if (back) ids.add(back);
  }
  let forward: string | null = id;
  for (let i = 0; forward && i < 50; i++) {
    const row: { renewed_by: string | null } | null = await db
      .prepare('SELECT renewed_by FROM licences WHERE id = ?')
      .bind(forward)
      .first();
    forward = row?.renewed_by ?? null;
    if (forward) ids.add(forward);
  }
  return [...ids];
}

export interface NewLicence {
  id: string;
  key: string;
  key_hash: string;
  owner_id: string;
  email: string;
  business_name: string;
  plan_name: string;
  issued_date: string;
  expires_date: string | null;
  source: Licence['source'];
  order_id: string | null;
  reseller_id: string | null;
  renews_id: string | null;
  note: string;
}

let cachedKey: { pkcs8: string; key: Promise<CryptoKey> } | undefined;

function privateKey(env: Env) {
  if (!env.LICENCE_PRIVATE_KEY) {
    throw new Error('LICENCE_PRIVATE_KEY is not set.');
  }
  if (cachedKey?.pkcs8 !== env.LICENCE_PRIVATE_KEY) {
    cachedKey = {
      pkcs8: env.LICENCE_PRIVATE_KEY,
      key: importPrivateKey(env.LICENCE_PRIVATE_KEY),
    };
  }
  return cachedKey.key;
}

export async function signPayload(
  env: Env,
  payload: LicencePayload
): Promise<string> {
  return signLicence(payload, await privateKey(env));
}

export { privateKey as licencePrivateKey };

/** Signs a new key and returns the row to store. */
export async function makeLicence(
  env: Env,
  fields: Omit<NewLicence, 'id' | 'key' | 'key_hash'>
): Promise<NewLicence> {
  const id = randomId('L', 14);
  const key = await signPayload(env, {
    v: 1,
    id,
    name: fields.business_name.slice(0, 120),
    email: fields.email,
    plan: fields.plan_name,
    issued: fields.issued_date,
    expires: fields.expires_date,
  });
  return { ...fields, id, key, key_hash: await hashKey(key) };
}

const COLUMNS =
  'id, key, key_hash, owner_id, email, business_name, plan_name, issued_date, expires_date, source, order_id, reseller_id, renews_id, note, created_at';

function values(l: NewLicence, now: number) {
  return [
    l.id,
    l.key,
    l.key_hash,
    l.owner_id,
    l.email,
    l.business_name,
    l.plan_name,
    l.issued_date,
    l.expires_date,
    l.source,
    l.order_id,
    l.reseller_id,
    l.renews_id,
    l.note,
    now,
  ];
}

export function insertLicence(db: Db, l: NewLicence, now: number) {
  return db
    .prepare(
      `INSERT INTO licences (${COLUMNS}) VALUES (${COLUMNS.split(',')
        .map(() => '?')
        .join(', ')})`
    )
    .bind(...values(l, now));
}

/**
 * Insert that only happens if `guardSql` (a SELECT returning one value)
 * equals `guardValue` at that moment, inside the same batch.
 */
export function insertLicenceIf(
  db: Db,
  l: NewLicence,
  now: number,
  guardSql: string,
  guardArgs: unknown[]
) {
  return db
    .prepare(
      `INSERT INTO licences (${COLUMNS}) SELECT ${COLUMNS.split(',')
        .map(() => '?')
        .join(', ')} WHERE ${guardSql}`
    )
    .bind(...values(l, now), ...guardArgs);
}

/** What a customer or reseller may see of a licence. */
export function publicLicence(l: Licence) {
  return {
    id: l.id,
    key: l.revoked_at ? null : l.key,
    business_name: l.business_name,
    email: l.email,
    plan_name: l.plan_name,
    issued_date: l.issued_date,
    expires_date: l.expires_date,
    source: l.source,
    renewed_by: l.renewed_by,
    renews_id: l.renews_id,
    revoked: !!l.revoked_at,
    revoke_reason: l.revoked_at ? l.revoke_reason : '',
    max_devices: l.max_devices ?? DEFAULT_MAX_DEVICES,
  };
}

/**
 * Withdraws a key: voids unpaid commission on its order and, for a renewal,
 * puts the key it renewed back at the end of the chain, so the next renewal
 * isn't added on top of a year that was refunded.
 */
export function revokeStatements(
  db: Db,
  id: string,
  reason: string,
  now: number
) {
  return [
    db
      .prepare(
        'UPDATE licences SET revoked_at = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL'
      )
      .bind(now, reason, id),
    db
      .prepare('UPDATE licences SET renewed_by = NULL WHERE renewed_by = ?')
      .bind(id),
    db
      .prepare(
        `UPDATE commissions SET status = 'void' WHERE status = 'pending'
         AND order_id = (SELECT order_id FROM licences WHERE id = ?)`
      )
      .bind(id),
  ];
}

/** Gives a withdrawn key back, in its old place in the chain if it's free. */
export function unrevokeStatements(db: Db, id: string) {
  return [
    db
      .prepare(
        "UPDATE licences SET revoked_at = NULL, revoke_reason = '' WHERE id = ? AND revoked_at IS NOT NULL"
      )
      .bind(id),
    db
      .prepare(
        `UPDATE licences SET renewed_by = ?1 WHERE renewed_by IS NULL
         AND id = (SELECT renews_id FROM licences WHERE id = ?1)`
      )
      .bind(id),
  ];
}
