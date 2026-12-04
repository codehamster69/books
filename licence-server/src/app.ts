/**
 * Endpoints the desktop app calls. Both are optional for the app: offline,
 * it keeps working from its local records.
 */
import { signCheckin, signTrial } from '../../utils/licence/index.js';
import { rateLimit } from './db.js';
import type { Env } from './env.js';
import { clientIp, HttpError, json, rateKey } from './http.js';
import { licencePrivateKey } from './licences.js';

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
 * POST /api/app/checkin { key_hash, machine, name, version }
 * Records the computer against its licence (shown in the customer's
 * account) and answers, signed, whether the licence has been withdrawn.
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
    'SELECT id, revoked_at FROM licences WHERE key_hash = ?'
  )
    .bind(keyHash)
    .first<{ id: string; revoked_at: number | null }>();
  if (!licence) {
    // Keys made by hand with scripts/issue-key.mjs are not on file.
    return json({ known: false });
  }
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO devices (licence_id, machine, name, app_version, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (licence_id, machine) DO UPDATE SET name = excluded.name,
       app_version = excluded.app_version, last_seen = excluded.last_seen, hidden_at = NULL`
  )
    .bind(licence.id, machine, name, version, now, now)
    .run();
  const token = await signCheckin(
    {
      v: 1,
      id: licence.id,
      machine,
      nonce,
      revoked: !!licence.revoked_at,
      at: new Date(now).toISOString(),
    },
    await licencePrivateKey(env)
  );
  return json({ known: true, token });
}

/** GET /api/revoked: withdrawn licence ids, for building app releases. */
export async function revokedList(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT id FROM licences WHERE revoked_at IS NOT NULL ORDER BY id'
  ).all<{ id: string }>();
  return json({ revoked: results.map((r) => r.id) });
}
