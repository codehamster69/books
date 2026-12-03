/**
 * Pure helpers for the key server: no network, no secrets held here, so the
 * app's test suite covers them.
 */
import { addDays, LicencePayload, verifyLicence } from '../../utils/licence';

export interface Plan {
  /** Shown in the app, e.g. "Standard (1 year)". */
  name: string;
  /** Price in paise, exactly as charged (GST included). */
  amount: number;
  /** Length in months; 0 means perpetual. */
  months: number;
}

/**
 * A payment as every provider reports it once translated, so the licence
 * rules do not depend on which payment company is used.
 */
export interface Payment {
  /** Provider's payment id; becomes the licence id. */
  id: string;
  /** Amount in paise. */
  amount: number;
  currency: string;
  /** Only 'paid' issues a key. */
  status: 'paid' | 'pending' | 'failed' | 'refunded';
  email: string;
  /** Unix seconds. */
  paidAt: number;
  /** Extra fields from the payment page: business_name, renew_key. */
  fields: Record<string, string>;
}

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** HMAC-SHA256 of `message`, as hex or base64. */
export async function hmac(
  message: string,
  secret: string,
  encoding: 'hex' | 'base64'
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  if (encoding === 'hex') {
    return toHex(mac);
  }
  let binary = '';
  for (const byte of new Uint8Array(mac)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Constant-time check of a webhook signature. */
export async function checkHmac(
  message: string,
  signature: string,
  secret: string,
  encoding: 'hex' | 'base64'
): Promise<boolean> {
  return sameText(await hmac(message, secret, encoding), signature);
}

/** The plan is chosen by the amount paid, so a note cannot upgrade it. */
export function planFor(payment: Payment, plans: Plan[]): Plan {
  const plan = plans.find(
    (p) => p.amount === payment.amount && payment.currency === 'INR'
  );
  if (!plan) {
    throw new Error(
      `No plan costs ${payment.amount} paise (${payment.currency}).`
    );
  }
  return plan;
}

function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)
  ).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/**
 * Builds the licence for a captured payment. The result depends only on the
 * payment, so issuing twice (webhook retry, customer revisiting the key page)
 * gives the same key and the server needs no database.
 *
 * A renewal pays with the old key in the `renew_key` note: the new term starts
 * when the old one ends, so renewing early loses nothing.
 */
export async function buildLicence(
  payment: Payment,
  plans: Plan[],
  publicKey: CryptoKey
): Promise<LicencePayload> {
  if (payment.status !== 'paid') {
    throw new Error(`Payment ${payment.id} is ${payment.status}, not paid.`);
  }
  const plan = planFor(payment, plans);
  const n = payment.fields;
  const paidOn = new Date(payment.paidAt * 1000).toISOString().slice(0, 10);
  const email = (payment.email || n.email || '').trim();

  let start = paidOn;
  if (n.renew_key && plan.months) {
    try {
      const old = await verifyLicence(n.renew_key, publicKey);
      if (old.expires && old.expires >= paidOn) {
        start = addDays(old.expires, 1);
      }
    } catch {
      // Not a genuine key: renew from the payment date.
    }
  }

  return {
    v: 1,
    id: payment.id,
    name: (n.business_name || n.name || email).trim().slice(0, 120),
    email,
    plan: plan.name,
    issued: paidOn,
    expires: plan.months ? addDays(addMonths(start, plan.months), -1) : null,
  };
}
