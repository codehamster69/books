/**
 * Making licence keys. Keys are signed with the same code the app verifies
 * with (utils/licence), so a key from here is exactly what the app accepts.
 */
import type { Db } from './sql.js';
import { hashKey, LicencePayload, signLicence } from '../../utils/licence/index.js';
import { importPrivateKey, randomId } from './crypto.js';
import type { Licence } from './db.js';
import type { Env } from './env.js';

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
  };
}
