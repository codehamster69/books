/** Random ids, hashes and one-time passwords, all on WebCrypto. */

const encoder = new TextEncoder();
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Random id from an unambiguous alphabet, e.g. randomId('L', 12). */
export function randomId(prefix: string, length = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  // 256 is a multiple of 32, so this has no bias.
  return prefix + Array.from(bytes, (b) => ALPHABET[b % 32]).join('');
}

/** 32 random bytes as hex: session tokens and claims. */
export function randomToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Uniform random 6-digit code. */
export function randomCode(): string {
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n < limit) {
      return String(n % 1_000_000).padStart(6, '0');
    }
  }
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

export async function sha256(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function hmacKey(secret: string | Uint8Array, hash: string) {
  return crypto.subtle.importKey(
    'raw',
    (typeof secret === 'string'
      ? encoder.encode(secret)
      : secret) as BufferSource,
    { name: 'HMAC', hash },
    false,
    ['sign']
  );
}

export async function hmacHex(
  message: string,
  secret: string
): Promise<string> {
  const key = await hmacKey(secret, 'SHA-256');
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

export async function hmacBase64(
  message: string,
  secret: string
): Promise<string> {
  const key = await hmacKey(secret, 'SHA-256');
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  );
  let binary = '';
  for (const b of mac) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Constant-time comparison of two strings. */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function fromBase32(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = alphabet.indexOf(ch);
    if (i < 0) {
      throw new Error('ADMIN_TOTP_SECRET is not base32.');
    }
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** RFC 6238 code (SHA-1, 30 s, 6 digits) for a time step. */
export async function totpAt(secret: string, step: number): Promise<string> {
  const key = await hmacKey(fromBase32(secret), 'SHA-1');
  const counter = new Uint8Array(8);
  let n = step;
  for (let i = 7; i >= 0; i--) {
    counter[i] = n & 0xff;
    n = Math.floor(n / 256);
  }
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const offset = mac[19] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

/**
 * Accepts the current code and one step either side (clock drift).
 * Returns the matching time step, or -1.
 */
export async function checkTotp(
  secret: string,
  code: string,
  nowMs: number
): Promise<number> {
  if (!/^\d{6}$/.test(code)) {
    return -1;
  }
  const step = Math.floor(nowMs / 30_000);
  let found = -1;
  for (const s of [step - 1, step, step + 1]) {
    if (sameText(await totpAt(secret, s), code)) {
      found = s;
    }
  }
  return found;
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function importPrivateKey(pkcs8: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    fromBase64Url(pkcs8),
    { name: 'Ed25519' },
    false,
    ['sign']
  );
}
