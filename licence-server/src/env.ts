import type { Db } from './sql.js';

/**
 * Settings the server reads: Vercel environment variables (Project
 * Settings > Environment Variables), plus the database.
 */
export interface Env {
  DB: Db;

  // Secrets
  /** base64url PKCS#8 Ed25519 private key (scripts/generate-keypair.mjs). */
  LICENCE_PRIVATE_KEY: string;
  /** base64url raw Ed25519 public key; the same one the app embeds. */
  LICENCE_PUBLIC_KEY: string;
  /** Long random text used to hash sign-in codes. */
  SESSION_SECRET: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  /** Secret typed when creating the webhook in Razorpay's dashboard. */
  RAZORPAY_WEBHOOK_SECRET?: string;
  CASHFREE_APP_ID?: string;
  CASHFREE_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
  /** Cashfree Verification Suite keys, for the app's GSTIN lookup. */
  CASHFREE_VERIFY_CLIENT_ID?: string;
  CASHFREE_VERIFY_CLIENT_SECRET?: string;
  /** Base32 secret of the admin's authenticator app (required for admin). */
  ADMIN_TOTP_SECRET?: string;

  // Vars
  /** Public address of the site, e.g. https://ledra.hokora.xyz (no trailing slash). */
  SITE_URL: string;
  /** "razorpay", "cashfree", or "fake" for local testing (needs DEV_MODE). */
  PAYMENT_PROVIDER: string;
  /** "sandbox" or "production". */
  CASHFREE_ENV?: string;
  /** Comma-separated emails that may sign in as admin. */
  ADMIN_EMAILS: string;
  /** e.g. "Ledra <keys@<your domain>>". */
  MAIL_FROM?: string;
  /** JSON list of plans; see pricing.ts. */
  PLANS: string;
  /** GST rate in percent, e.g. "18". */
  GST_RATE: string;
  /** JSON seller details printed on invoices; see pricing.ts. */
  SELLER: string;
  /** Up to 3 letters at the start of invoice numbers, e.g. "LED". */
  INVOICE_PREFIX: string;
  /** "1" lets a sandbox payment provider issue keys (testing only). */
  ALLOW_SANDBOX?: string;
  /** "1" only on a developer's machine: shows sign-in codes on screen. */
  DEV_MODE?: string;
}

export const isDev = (env: Env, url: URL) =>
  env.DEV_MODE === '1' &&
  (url.hostname === 'localhost' || url.hostname === '127.0.0.1');

export function adminEmails(env: Env): string[] {
  return (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
