// GENERATED COPY of utils/licence/index.ts.
// Do not edit here: edit utils/licence/index.ts, then run `npm run sync`.
// A test fails if the two differ. The copy exists because the Vercel
// Function can only load files inside this ES-module package.

/**
 * Offline licence keys.
 *
 * A key is `LEDRA1.<payload>.<signature>`: the payload is base64url JSON and
 * the signature is Ed25519 over the text `LEDRA1.<payload>`, made with a
 * private key that only the key-issuing server holds. The app embeds the
 * public key, so it verifies keys without a network call and never needs a
 * licence server to stay up.
 *
 * This file uses only WebCrypto and plain JS, so the Electron main process,
 * the tests and the Cloudflare Worker in `licence-server/` share it.
 *
 * Without a valid key the app stays usable read-only: a business can always
 * open, view, print and export its own books.
 */

export const KEY_PREFIX = 'LEDRA1';
export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 15;
const DAY_MS = 86_400_000;

export interface LicencePayload {
  v: 1;
  /** Unique id, e.g. the payment id that bought it; used for revocation. */
  id: string;
  name: string;
  email: string;
  plan: string;
  /** YYYY-MM-DD */
  issued: string;
  /** YYYY-MM-DD, last day of full use; null for a perpetual key. */
  expires: string | null;
}

export type LicenceState =
  | 'unenforced'
  | 'trial'
  | 'trialEnded'
  | 'active'
  | 'grace'
  | 'expired';

export interface LicenceStatus {
  state: LicenceState;
  /** False means the books are read-only. */
  writable: boolean;
  /** Days of full use left (trial, active with expiry, or grace). */
  daysLeft?: number;
  licence?: LicencePayload;
  /** Why a stored key was not accepted, if one was. */
  keyError?: string;
}

// ---------- encoding ----------

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) {
    throw new Error('bad base64url');
  }
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const encoder = new TextEncoder();

/** Removes spaces and line breaks that email clients add to long keys. */
export function normalizeKey(key: string): string {
  return key.replace(/\s+/g, '');
}

function isDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

function checkPayload(value: unknown): LicencePayload {
  const p = value as Partial<LicencePayload> | null;
  const ok =
    !!p &&
    p.v === 1 &&
    typeof p.id === 'string' &&
    !!p.id &&
    typeof p.name === 'string' &&
    typeof p.email === 'string' &&
    typeof p.plan === 'string' &&
    isDate(p.issued) &&
    (p.expires === null || isDate(p.expires));
  if (!ok) {
    throw new Error('This licence key is not valid.');
  }
  return p as LicencePayload;
}

// ---------- signing and verifying ----------

export async function importPublicKey(publicKey: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    fromBase64Url(publicKey),
    { name: 'Ed25519' },
    false,
    ['verify']
  );
}

async function signToken(
  prefix: string,
  payload: unknown,
  privateKey: CryptoKey
): Promise<string> {
  const body = `${prefix}.${toBase64Url(
    encoder.encode(JSON.stringify(payload))
  )}`;
  const signature = await crypto.subtle.sign(
    { name: 'Ed25519' },
    privateKey,
    encoder.encode(body)
  );
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Returns the parsed JSON of a genuine token, or null. */
async function verifyToken(
  prefix: string,
  token: string,
  publicKey: CryptoKey
): Promise<unknown> {
  const parts = normalizeKey(token).split('.');
  if (parts.length !== 3 || parts[0] !== prefix) {
    return null;
  }
  try {
    const genuine = await crypto.subtle.verify(
      { name: 'Ed25519' },
      publicKey,
      fromBase64Url(parts[2]),
      encoder.encode(`${parts[0]}.${parts[1]}`)
    );
    if (!genuine) {
      return null;
    }
    return JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
  } catch {
    return null;
  }
}

/** Used by the key server and the tests; the app never holds a private key. */
export async function signLicence(
  payload: LicencePayload,
  privateKey: CryptoKey
): Promise<string> {
  return signToken(KEY_PREFIX, checkPayload(payload), privateKey);
}

/** Returns the payload of a genuine key, or throws with a readable reason. */
export async function verifyLicence(
  key: string,
  publicKey: CryptoKey
): Promise<LicencePayload> {
  const json = await verifyToken(KEY_PREFIX, key, publicKey);
  if (json === null) {
    throw new Error('This licence key is not valid.');
  }
  return checkPayload(json);
}

// ---------- trial records from the key server ----------

export const TRIAL_PREFIX = 'LEDRATRIAL1';

export interface TrialRecord {
  v: 1;
  /** Hashed machine id; never the raw id. */
  machine: string;
  /** ISO time the key server first saw this machine. */
  started: string;
}

export async function signTrial(
  record: TrialRecord,
  privateKey: CryptoKey
): Promise<string> {
  return signToken(TRIAL_PREFIX, record, privateKey);
}

/** The server's trial start for this machine, or null if not genuine. */
export async function verifyTrial(
  token: string,
  machine: string,
  publicKey: CryptoKey
): Promise<string | null> {
  const record = (await verifyToken(
    TRIAL_PREFIX,
    token,
    publicKey
  )) as Partial<TrialRecord> | null;
  if (
    !record ||
    record.v !== 1 ||
    record.machine !== machine ||
    typeof record.started !== 'string' ||
    Number.isNaN(Date.parse(record.started))
  ) {
    return null;
  }
  return record.started;
}

// ---------- online check-in replies from the key server ----------

export const CHECKIN_PREFIX = 'LEDRACHECK1';

/**
 * The key server's answer when the app checks in with its licence: whether
 * the licence has been withdrawn and whether this computer holds one of its
 * seats. Signed, so it can't be faked, and bound to one computer and a
 * fresh nonce, so it can't be copied to another computer or replayed.
 */
export interface CheckinRecord {
  v: 1;
  /** Licence id the answer is about. */
  id: string;
  /** Hashed machine id that asked. */
  machine: string;
  /** Random value the app sent, so an old answer can't be replayed. */
  nonce: string;
  revoked: boolean;
  /**
   * Whether this computer holds one of the key's seats. Missing (an old
   * server) counts as no.
   */
  active?: boolean;
  /** Computers the key may be active on at once. */
  max?: number;
  /** Seats in use, this computer included if it holds one. */
  used?: number;
  /** ISO time of the answer. */
  at: string;
}

export async function signCheckin(
  record: CheckinRecord,
  privateKey: CryptoKey
): Promise<string> {
  return signToken(CHECKIN_PREFIX, record, privateKey);
}

/** The server's answer for this licence and machine, or null if not genuine. */
export async function verifyCheckin(
  token: string,
  expected: { id: string; machine: string; nonce: string },
  publicKey: CryptoKey
): Promise<CheckinRecord | null> {
  const record = (await verifyToken(
    CHECKIN_PREFIX,
    token,
    publicKey
  )) as Partial<CheckinRecord> | null;
  if (
    !record ||
    record.v !== 1 ||
    record.id !== expected.id ||
    record.machine !== expected.machine ||
    !expected.nonce ||
    record.nonce !== expected.nonce ||
    typeof record.revoked !== 'boolean' ||
    (record.active !== undefined && typeof record.active !== 'boolean') ||
    (record.max !== undefined && typeof record.max !== 'number') ||
    (record.used !== undefined && typeof record.used !== 'number') ||
    typeof record.at !== 'string' ||
    Number.isNaN(Date.parse(record.at))
  ) {
    return null;
  }
  return record as CheckinRecord;
}

// ---------- seats: how many computers use one key ----------

/**
 * A computer may use a key while it holds a seat: a signed check-in answer
 * for this key and this computer saying `active`, no older than SEAT_DAYS.
 * The app checks in at start and through the day, so an online computer
 * never gets near the limit; one that stays offline longer must reconnect
 * once. The key server frees a seat that has not checked in for as long.
 */
export const SEAT_DAYS = 30;

export const CONFIRM_ONLINE =
  'Ledra needs to confirm this licence key online once on this computer. Connect to the internet and reopen Ledra (or enter the key again under Settings > Licence).';

/**
 * Why this computer may not use the licence right now, or undefined when
 * it holds a fresh seat. `now` should never go backwards (see
 * LicenceManager), so turning the clock back doesn't stretch a seat.
 */
export function seatProblem(
  seat: CheckinRecord | null | undefined,
  licenceId: string,
  machine: string | undefined,
  now: Date
): string | undefined {
  if (!seat || !machine || seat.id !== licenceId || seat.machine !== machine) {
    return CONFIRM_ONLINE;
  }
  if (seat.revoked) {
    return 'This licence key has been withdrawn.';
  }
  if (seat.active !== true) {
    return seatLimitMessage(seat);
  }
  const at = Date.parse(seat.at);
  if (at > now.getTime() + DAY_MS) {
    return CONFIRM_ONLINE;
  }
  if (now.getTime() - at > SEAT_DAYS * DAY_MS) {
    return `Ledra has not been able to confirm this licence online for ${SEAT_DAYS} days. Connect to the internet and reopen Ledra.`;
  }
  return undefined;
}

/** Days until this computer must check in again, for a gentle warning. */
export function seatDaysLeft(seat: CheckinRecord, now: Date): number {
  return daysUntil(Date.parse(seat.at) + SEAT_DAYS * DAY_MS, now);
}

export function seatLimitMessage(seat: Pick<CheckinRecord, 'max'>): string {
  const max = seat.max ?? 3;
  return `This licence key is already in use on ${max} computer${
    max === 1 ? '' : 's'
  }, the most it allows at once. Remove a computer you no longer use in your Ledra account online, then try again. People in your office who connect to your main computer over the network don't need their own key.`;
}

/** SHA-256 of a normalised key, as hex: how the app names its key online. */
export async function hashKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(normalizeKey(key))
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * The trial began at the earliest believable time any store remembers.
 * Times in the future (a wrong clock or an edited file) are ignored, so a
 * deleted or edited record can only ever shorten the trial, never extend it.
 */
export function earliestTrialStart(
  candidates: (string | undefined | null)[],
  now: Date
): string | undefined {
  const limit = now.getTime() + DAY_MS;
  const times = candidates
    .map((c) => (c ? Date.parse(c) : NaN))
    .filter((t) => !Number.isNaN(t) && t <= limit);
  return times.length ? new Date(Math.min(...times)).toISOString() : undefined;
}

// ---------- status ----------

function startOfDay(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function daysUntil(endMs: number, now: Date): number {
  return Math.max(0, Math.ceil((endMs - now.getTime()) / DAY_MS));
}

export function addDays(date: string, days: number): string {
  return new Date(startOfDay(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export interface StatusInput {
  now: Date;
  /** ISO time the app first ran on this computer. */
  trialStartedAt: string;
  licence?: LicencePayload;
  keyError?: string;
  revokedIds?: readonly string[];
  /**
   * Set when the key may not be used on this computer (no seat; see
   * seatProblem). The computer then counts as on trial, with this reason.
   */
  seatProblem?: string;
}

/** Pure: decides what the app may do from what is stored. */
export function getLicenceStatus(input: StatusInput): LicenceStatus {
  const { now, licence, keyError } = input;

  if (licence && input.revokedIds?.includes(licence.id)) {
    return trialStatus(input, 'This licence key has been withdrawn.');
  }

  if (licence && input.seatProblem) {
    return trialStatus(input, input.seatProblem);
  }

  if (licence) {
    if (licence.expires === null) {
      return { state: 'active', writable: true, licence };
    }

    // The expiry date itself is still a full day of use.
    const end = startOfDay(licence.expires) + DAY_MS;
    if (now.getTime() < end) {
      return {
        state: 'active',
        writable: true,
        daysLeft: daysUntil(end, now),
        licence,
      };
    }

    const graceEnd = end + GRACE_DAYS * DAY_MS;
    if (now.getTime() < graceEnd) {
      return {
        state: 'grace',
        writable: true,
        daysLeft: daysUntil(graceEnd, now),
        licence,
      };
    }
    return { state: 'expired', writable: false, daysLeft: 0, licence };
  }

  return trialStatus(input, keyError);
}

function trialStatus(input: StatusInput, keyError?: string): LicenceStatus {
  const started = Date.parse(input.trialStartedAt);
  const end =
    (Number.isNaN(started) ? input.now.getTime() : started) +
    TRIAL_DAYS * DAY_MS;
  const daysLeft = daysUntil(end, input.now);
  const status: LicenceStatus =
    daysLeft > 0
      ? { state: 'trial', writable: true, daysLeft }
      : { state: 'trialEnded', writable: false, daysLeft: 0 };
  if (keyError) {
    status.keyError = keyError;
  }
  return status;
}

/** The message shown when a write is refused. */
export function readOnlyReason(status: LicenceStatus): string {
  const tail =
    'Your books are read-only: you can still open, view, print and export everything. Add a licence key under Settings > Licence to make changes.';
  if (status.state === 'expired') {
    return `Your Ledra licence expired on ${status.licence?.expires}. ${tail}`;
  }
  if (status.keyError) {
    return `${status.keyError} ${tail}`;
  }
  return `Your free trial has ended. ${tail}`;
}
