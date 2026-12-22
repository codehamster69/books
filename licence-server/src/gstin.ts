/**
 * POST /api/app/gstin { gstin, key_hash?, machine }
 *
 * Registered name, status and address for a GSTIN, for the desktop app's
 * party form. Answers come from Cashfree's GSTIN verification (a paid,
 * licensed source that reads the GST system; nobody scrapes the portal or
 * its captcha) and are cached in the database so repeat lookups are free.
 *
 * Open to licensed keys (300 a day) and trial computers (20 a day).
 * Secrets: CASHFREE_VERIFY_CLIENT_ID, CASHFREE_VERIFY_CLIENT_SECRET.
 * Cashfree's Verification Suite has its own keys, separate from payments.
 */
import { isValidGstin } from './gstin-format.js';
import { rateLimit } from './db.js';
import type { Env } from './env.js';
import { clientIp, HttpError, json, rateKey } from './http.js';

const MACHINE = /^[\w-]{16,64}$/;
const DAY = 24 * 60 * 60 * 1000;
/** Found GSTINs are re-read after this; a status can change. */
const FOUND_TTL = 7 * DAY;
const NOT_FOUND_TTL = DAY;

export interface GstinDetails {
  gstin: string;
  legalName: string;
  tradeName: string;
  status: string;
  taxpayerType: string;
  constitution: string;
  registeredOn: string;
  address: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    pincode: string;
  };
  checkedAt: string;
}

type Lookup =
  | { found: true; details: GstinDetails }
  | { found: false; message: string };

export async function lookup(request: Request, env: Env): Promise<Response> {
  const text = await request.text();
  if (text.length > 2048) {
    throw new HttpError(413, 'too large');
  }
  let b: Record<string, unknown> = {};
  try {
    b = (JSON.parse(text) as Record<string, unknown>) ?? {};
  } catch {
    // treated as empty below
  }
  const gstin = String(b.gstin ?? '').toUpperCase();
  if (!isValidGstin(gstin)) {
    throw new HttpError(400, 'That is not a valid GSTIN.');
  }
  const machine = b.machine;
  if (typeof machine !== 'string' || !MACHINE.test(machine)) {
    throw new HttpError(400, 'bad machine id');
  }

  await allow(env, b.key_hash, machine, rateKey(clientIp(request)));

  const now = Date.now();
  const cached = await env.DB.prepare(
    'SELECT found, details_json, fetched_at FROM gstin_cache WHERE gstin = ?'
  )
    .bind(gstin)
    .first<{ found: number; details_json: string; fetched_at: number }>();
  if (cached) {
    const ttl = cached.found ? FOUND_TTL : NOT_FOUND_TTL;
    if (now - cached.fetched_at < ttl) {
      return json(JSON.parse(cached.details_json) as Lookup);
    }
  }

  const answer = await fetchFromCashfree(env, gstin, now);
  await env.DB.prepare(
    `INSERT INTO gstin_cache (gstin, found, details_json, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (gstin) DO UPDATE SET found = excluded.found,
       details_json = excluded.details_json, fetched_at = excluded.fetched_at`
  )
    .bind(gstin, answer.found ? 1 : 0, JSON.stringify(answer), now)
    .run();
  return json(answer);
}

async function allow(env: Env, keyHash: unknown, machine: string, net: string) {
  if (typeof keyHash === 'string' && /^[0-9a-f]{64}$/.test(keyHash)) {
    const licence = await env.DB.prepare(
      'SELECT id, revoked_at FROM licences WHERE key_hash = ?'
    )
      .bind(keyHash)
      .first<{ id: string; revoked_at: number | null }>();
    if (licence && !licence.revoked_at) {
      await rateLimit(env.DB, `gstin:licence:${licence.id}`, 300, 86400);
      return;
    }
  }
  const trial = await env.DB.prepare(
    'SELECT 1 AS ok FROM trials WHERE machine = ?'
  )
    .bind(machine)
    .first<{ ok: number }>();
  if (!trial) {
    throw new HttpError(403, 'GSTIN lookup needs a Ledra licence or trial.');
  }
  await rateLimit(env.DB, `gstin:trial:${machine}`, 20, 86400);
  // Machine ids are free to invent and each lookup costs money.
  await rateLimit(env.DB, `gstin:trial-ip:${net}`, 60, 86400);
}

function base(env: Env) {
  return env.CASHFREE_ENV === 'production'
    ? 'https://api.cashfree.com'
    : 'https://sandbox.cashfree.com';
}

async function fetchFromCashfree(
  env: Env,
  gstin: string,
  now: number
): Promise<Lookup> {
  if (!env.CASHFREE_VERIFY_CLIENT_ID || !env.CASHFREE_VERIFY_CLIENT_SECRET) {
    throw new HttpError(503, 'GSTIN lookup is not switched on yet.');
  }
  let response: Response;
  try {
    response = await fetch(`${base(env)}/verification/gstin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': env.CASHFREE_VERIFY_CLIENT_ID,
        'x-client-secret': env.CASHFREE_VERIFY_CLIENT_SECRET,
      },
      body: JSON.stringify({ GSTIN: gstin }),
    });
  } catch {
    throw new HttpError(502, 'The GST lookup service could not be reached.');
  }
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    // eslint-disable-next-line no-console
    console.error('cashfree gstin', response.status, data.code, data.message);
    throw new HttpError(
      502,
      response.status === 429
        ? 'The GST lookup service is busy; try again in a minute.'
        : 'The GST lookup service did not answer properly.'
    );
  }
  return parseCashfreeGstin(data, gstin, now);
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const join = (...parts: unknown[]) => parts.map(str).filter(Boolean).join(', ');

/** Cashfree's answer in Ledra's words (exported for tests). */
export function parseCashfreeGstin(
  data: Record<string, unknown>,
  gstin: string,
  now: number
): Lookup {
  const valid = data.valid === true || data.valid === 'true';
  if (!valid || !str(data.legal_name_of_business)) {
    return {
      found: false,
      message: str(data.message) || "GSTIN doesn't exist",
    };
  }
  const split = (data.principal_place_split_address ?? {}) as Record<
    string,
    unknown
  >;
  let line1 = join(
    split.flat_number,
    split.building_number,
    split.building_name
  );
  let line2 = join(split.street, split.location);
  if (!line1) {
    line1 = line2 || str(data.principal_place_address);
    line2 = line1 === line2 ? '' : line2;
  }
  return {
    found: true,
    details: {
      gstin,
      legalName: str(data.legal_name_of_business),
      tradeName: str(data.trade_name_of_business),
      status: str(data.gst_in_status),
      taxpayerType: str(data.taxpayer_type),
      constitution: str(data.constitution_of_business),
      registeredOn: str(data.date_of_registration),
      address: {
        line1,
        line2,
        city: str(split.city) || str(split.district),
        state: str(split.state),
        pincode: str(split.pincode),
      },
      checkedAt: new Date(now).toISOString(),
    },
  };
}
