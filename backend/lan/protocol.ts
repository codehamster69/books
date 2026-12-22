/**
 * Wire format for sharing a company over the office LAN.
 *
 * One computer (the host) keeps the company file and answers requests from
 * the others. Every request and reply is encrypted and authenticated with
 * AES-256-GCM under a key derived from the sharing code the host shows, so
 * someone on the same network can neither read the books nor send requests
 * without the code. Each request carries a time and a random nonce, and the
 * host refuses stale or repeated ones.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomInt,
  scryptSync,
} from 'crypto';
import type { BackendResponse } from 'utils/ipc/types';

export { isLanPath, LAN_PATH_PREFIX } from 'utils/lanPath';

export const LAN_DEFAULT_PORT = 47820;
export const LAN_MAX_BODY = 64 * 1024 * 1024;
/** Requests older or newer than this are refused. */
export const LAN_MAX_CLOCK_SKEW_MS = 5 * 60_000;

export type LanKind =
  | 'hello'
  | 'schema'
  | 'call'
  | 'bespoke'
  | 'auth'
  | 'changes'
  | 'bye';

export interface LanRequest {
  client: string;
  /** Computer name shown on the host */
  name: string;
  ts: number;
  nonce: string;
  kind: LanKind;
  /** Why this computer's own licence forbids changes, or null */
  licenceDenial?: string | null;
  method?: string;
  args?: unknown[];
}

export interface LanReply {
  nonce: string;
  response: BackendResponse;
}

export interface LanHello {
  companyName: string;
  countryCode: string;
  hostName: string;
  appVersion: string;
}

export interface SealedBox {
  iv: string;
  data: string;
  tag: string;
}

// No 0/O or 1/I/L, so a code read aloud or copied by hand survives.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A new sharing code, e.g. `K7QM-2XRP-T9DA-HV4N-WC6E` (about 99 bits). */
export function newSharingCode(): string {
  const groups: string[] = [];
  for (let group = 0; group < 5; group++) {
    let text = '';
    for (let i = 0; i < 4; i++) {
      text += ALPHABET[randomInt(ALPHABET.length)];
    }
    groups.push(text);
  }
  return groups.join('-');
}

export function normalizeSharingCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidSharingCode(code: string): boolean {
  const clean = normalizeSharingCode(code);
  return (
    clean.length === 20 && [...clean].every((char) => ALPHABET.includes(char))
  );
}

export function deriveLanKey(code: string): Buffer {
  return scryptSync(normalizeSharingCode(code), 'ledra-lan-v1', 32);
}

/** JSON that keeps Dates and byte arrays, which IPC would have kept. */
export function encode(value: unknown): string {
  return JSON.stringify(value, function (this: unknown, key: string, raw) {
    const original = (this as Record<string, unknown>)[key];
    // An undefined argument must stay undefined, not become null, so that
    // default parameters still apply on the other side.
    if (original === undefined && Array.isArray(this)) {
      return { $undefined: true };
    }
    if (original instanceof Date) {
      return { $date: original.toISOString() };
    }
    if (original instanceof Uint8Array) {
      return { $bytes: Buffer.from(original).toString('base64') };
    }
    return raw as unknown;
  });
}

export function decode(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value);
      const record = value as Record<string, unknown>;
      if (keys.length === 1 && typeof record.$date === 'string') {
        return new Date(record.$date);
      }
      if (keys.length === 1 && record.$undefined === true) {
        return undefined;
      }
      if (keys.length === 1 && typeof record.$bytes === 'string') {
        return Buffer.from(record.$bytes, 'base64');
      }
    }
    return value;
  });
}

export function seal(key: Buffer, value: unknown): SealedBox {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([
    cipher.update(encode(value), 'utf-8'),
    cipher.final(),
  ]);
  return {
    iv: iv.toString('base64'),
    data: data.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/** The sealed value, or throws if it was not sealed with this key. */
export function unseal(key: Buffer, box: SealedBox): unknown {
  // Without a fixed length Node accepts tags as short as 4 bytes, which are
  // far easier to forge.
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(box.iv, 'base64'),
    { authTagLength: 16 }
  );
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const text = Buffer.concat([
    decipher.update(Buffer.from(box.data, 'base64')),
    decipher.final(),
  ]).toString('utf-8');
  return decode(text);
}

export function newNonce(): string {
  return randomBytes(16).toString('base64');
}
