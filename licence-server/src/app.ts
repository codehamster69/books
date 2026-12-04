/**
 * Endpoints the desktop app calls. The trial check is optional for the
 * app; the check-in is how a key is activated on a computer and kept
 * active (see takeSeat).
 */
import { signCheckin, signTrial } from './licence-lib.js';
import { rateLimit } from './db.js';
import type { Env } from './env.js';
import { clientIp, HttpError, json, rateKey } from './http.js';
import { keyFamily, licencePrivateKey, SEAT_DAYS } from './licences.js';

const DAY_MS = 86_400_000;

const MACHINE = /^[\w-]{16,64}$/;

const ip = (request: Request) => rateKey(clientIp(request));

async function body(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 4096) {
    throw new HttpError(413, 'too large');
  }
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** POST /trial { machine } -> signed record of this machine's first visit. */
export async function trial(request: Request, env: Env) {
  const { machine } = await body(request);
  if (typeof machine !== 'string' || !MACHINE.test(machine)) {
    return new Response('bad machine id', { status: 400 });
  }
  await rateLimit(env.DB, `trial:${ip(request)}`, 30, 3600);
  const started = new Date().toISOString();
  const row = await env.DB.prepare(
    'INSERT INTO trials (machine, started) VALUES (?, ?) ON CONFLICT (machine) DO UPDATE SET machine = machine RETURNING started'
  )
    .bind(machine, started)
    .first<{ started: string }>();
  const token = await signTrial(
    { v: 1, machine, started: row?.started ?? started },
    await licencePrivateKey(env)
  );
  return json({ token });
}

/**
 * POST /api/app/checkin { key_hash, machine, nonce, name, version }
 * Gives the computer a seat on its licence if one of the key's
 * `max_devices` seats is free (or keeps the one it has), and answers,
 * signed: whether the licence has been withdrawn, whether this computer
 * holds a seat, and how many seats are used. The app needs a "holds a
 * seat" answer to activate a key and at least every SEAT_DAYS after.
 * The key itself never leaves the computer, only its SHA-256.
 */
export async function checkin(request: Request, env: Env) {
  const b = await body(request);
  const keyHash = b.key_hash;
  const machine = b.machine;
  if (typeof keyHash !== 'string' || !/^[0-9a-f]{64}$/.test(keyHash)) {
    return new Response('bad key hash', { status: 400 });
  }
  if (typeof machine !== 'string' || !MACHINE.test(machine)) {
    return new Response('bad machine id', { status: 400 });
  }
  const nonce = b.nonce;
  if (typeof nonce !== 'string' || !MACHINE.test(nonce)) {
    return new Response('bad nonce', { status: 400 });
  }
  const name = typeof b.name === 'string' ? b.name.slice(0, 80) : '';
  const version = typeof b.version === 'string' ? b.version.slice(0, 20) : '';
  await rateLimit(env.DB, `checkin:${ip(request)}`, 120, 3600);

  const licence = await env.DB.prepare(
    'SELECT id, revoked_at, max_devices FROM licences WHERE key_hash = ?'
  )
    .bind(keyHash)
    .first<{ id: string; revoked_at: number | null; max_devices: number }>();
  if (!licence) {
    // Keys made by hand with scripts/issue-key.mjs are not on file, so they
    // can't be activated; issue keys from the admin console instead.
    return json({ known: false });
  }
  const now = Date.now();
  const seat = licence.revoked_at
    ? { active: false, used: 0 }
    : await takeSeat(env, licence.id, machine, name, version, now);
  const token = await signCheckin(
    {
      v: 1,
      id: licence.id,
      machine,
      nonce,
      revoked: !!licence.revoked_at,
      active: seat.active,
      max: licence.max_devices,
      used: seat.used,
      at: new Date(now).toISOString(),
    },
    await licencePrivateKey(env)
  );
  return json({ known: true, token });
}

/**
 * Gives this computer one of the key's seats, or keeps the one it has.
 * A seat is a device row that isn't removed and checked in within
 * SEAT_DAYS. Each statement checks the count itself, so two computers
 * activating at once can't both take the last seat.
 */
async function takeSeat(
  env: Env,
  licenceId: string,
  machine: string,
  name: string,
  version: string,
  now: number
): Promise<{ active: boolean; used: number }> {
  const cutoff = now - SEAT_DAYS * DAY_MS;
  const family = JSON.stringify(await keyFamily(env.DB, licenceId));
  // Seats held by other computers on this key or its renewals.
  const others = `(SELECT COUNT(DISTINCT machine) FROM devices
       WHERE licence_id IN (SELECT value FROM json_each(?7)) AND machine != ?2
       AND hidden_at IS NULL AND last_seen > ?6)
     < (SELECT max_devices FROM licences WHERE id = ?1)`;
  // Already holding a seat: just refresh it.
  let result = await env.DB.prepare(
    `UPDATE devices SET name = ?3, app_version = ?4, last_seen = ?5
     WHERE licence_id = ?1 AND machine = ?2 AND hidden_at IS NULL AND last_seen > ?6`
  )
    .bind(licenceId, machine, name, version, now, cutoff)
    .run();
  if (!result.meta.changes) {
    // Known but removed or idle: take a seat back if one is free.
    result = await env.DB.prepare(
      `UPDATE devices SET name = ?3, app_version = ?4, last_seen = ?5, hidden_at = NULL
       WHERE licence_id = ?1 AND machine = ?2 AND ${others}`
    )
      .bind(licenceId, machine, name, version, now, cutoff, family)
      .run();
  }
  if (!result.meta.changes) {
    // New computer: add it if a seat is free.
    result = await env.DB.prepare(
      `INSERT INTO devices (licence_id, machine, name, app_version, first_seen, last_seen)
       SELECT ?1, ?2, ?3, ?4, ?5, ?5 WHERE ${others}
       ON CONFLICT (licence_id, machine) DO NOTHING`
    )
      .bind(licenceId, machine, name, version, now, cutoff, family)
      .run();
  }
  const row = await env.DB.prepare(
    `SELECT COUNT(DISTINCT machine) AS used FROM devices
     WHERE licence_id IN (SELECT value FROM json_each(?))
     AND hidden_at IS NULL AND last_seen > ?`
  )
    .bind(family, cutoff)
    .first<{ used: number }>();
  return { active: result.meta.changes > 0, used: Number(row?.used ?? 0) };
}

/** GET /api/revoked: withdrawn licence ids, for building app releases. */
export async function revokedList(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT id FROM licences WHERE revoked_at IS NOT NULL ORDER BY id'
  ).all<{ id: string }>();
  return json({ revoked: results.map((r) => r.id) });
}
