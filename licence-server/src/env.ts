/**
 * Settings the Worker reads. Secrets are set with `wrangler secret put`;
 * plain settings live in wrangler.toml under [vars].
 */
export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;

  // Secrets
  /** base64url PKCS#8 Ed25519 private key (scripts/generate-keypair.mjs). */
  LICENCE_PRIVATE_KEY: string;
  /** base64url raw Ed25519 public key; the same one the app embeds. */
  LICENCE_PUBLIC_KEY: string;
  /** Long random text used to hash sign-in codes. */
  SESSION_SECRET: string;
  CASHFREE_APP_ID?: string;
  CASHFREE_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
  /** Cashfree Verification Suite keys, for the app's GSTIN lookup. */
  CASHFREE_VERIFY_CLIENT_ID?: string;
  CASHFREE_VERIFY_CLIENT_SECRET?: string;
  /** Base32 secret of the admin's authenticator app (optional, advised). */
  ADMIN_TOTP_SECRET?: string;

  // Vars
  /** Public address of the site, e.g. https://ledra.in (no trailing slash). */
  SITE_URL: string;
  /** "cashfree", or "fake" for local testing (needs DEV_MODE). */
  PAYMENT_PROVIDER: string;
  /** "sandbox" or "production". */
  CASHFREE_ENV?: string;
  /** Comma-separated emails that may sign in as admin. */
  ADMIN_EMAILS: string;
  /** e.g. "Ledra <keys@ledra.in>". */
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
