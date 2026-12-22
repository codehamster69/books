/**
 * The licence portal API as one Vercel Function. vercel.json sends /api/*,
 * /trial, /invoice/* and /r/* here; the code is in ../../licence-server.
 *
 * Database: Turso (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN, set by the Turso
 * integration from the Vercel Marketplace). Tables are created or updated
 * on the first request after a deploy.
 */
import { createClient } from '@libsql/client/web';
import type { Env } from '../../licence-server/src/env.js';
import server from '../../licence-server/src/index.js';
import { migrate } from '../../licence-server/src/migrate.js';
import { type Db, libsqlDb } from '../../licence-server/src/sql.js';

let ready: Promise<Db> | undefined;

function database(): Promise<Db> {
  if (!ready) {
    const url = process.env.TURSO_DATABASE_URL;
    if (!url) {
      throw new Error('TURSO_DATABASE_URL is not set.');
    }
    const db = libsqlDb(
      createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN })
    );
    ready = migrate(db).then(() => db);
    ready.catch(() => {
      ready = undefined;
    });
  }
  return ready;
}

const v = (name: string, fallback = '') => process.env[name] ?? fallback;

async function handle(request: Request): Promise<Response> {
  let DB: Db;
  try {
    DB = await database();
  } catch (error) {
    console.error(error);
    return Response.json(
      { error: 'The licence server is not set up yet.' },
      { status: 503 }
    );
  }
  const env: Env = {
    DB,
    LICENCE_PRIVATE_KEY: v('LICENCE_PRIVATE_KEY'),
    LICENCE_PUBLIC_KEY: v('LICENCE_PUBLIC_KEY'),
    SESSION_SECRET: v('SESSION_SECRET'),
    RAZORPAY_KEY_ID: v('RAZORPAY_KEY_ID'),
    RAZORPAY_KEY_SECRET: v('RAZORPAY_KEY_SECRET'),
    RAZORPAY_WEBHOOK_SECRET: v('RAZORPAY_WEBHOOK_SECRET'),
    CASHFREE_APP_ID: v('CASHFREE_APP_ID'),
    CASHFREE_SECRET_KEY: v('CASHFREE_SECRET_KEY'),
    CASHFREE_ENV: v('CASHFREE_ENV', 'sandbox'),
    CASHFREE_VERIFY_CLIENT_ID: v('CASHFREE_VERIFY_CLIENT_ID'),
    CASHFREE_VERIFY_CLIENT_SECRET: v('CASHFREE_VERIFY_CLIENT_SECRET'),
    RESEND_API_KEY: v('RESEND_API_KEY'),
    ADMIN_TOTP_SECRET: v('ADMIN_TOTP_SECRET'),
    SITE_URL: v('SITE_URL').replace(/\/$/, ''),
    PAYMENT_PROVIDER: v('PAYMENT_PROVIDER', 'razorpay'),
    ADMIN_EMAILS: v('ADMIN_EMAILS'),
    MAIL_FROM: v('MAIL_FROM'),
    PLANS: v(
      'PLANS',
      '[{"id":"year","name":"Ledra (1 year)","price":599900,"months":12}]'
    ),
    GST_RATE: v('GST_RATE', '18'),
    // The same BUSINESS_* settings the website pages show.
    SELLER:
      v('SELLER') ||
      JSON.stringify({
        name: v('BUSINESS_LEGAL_NAME'),
        gstin: v('BUSINESS_GSTIN'),
        state_code: v('BUSINESS_STATE_CODE'),
        address: v('BUSINESS_ADDRESS'),
        email: v('BUSINESS_EMAIL'),
      }),
    INVOICE_PREFIX: v('INVOICE_PREFIX', 'LED'),
    ALLOW_SANDBOX: v('ALLOW_SANDBOX'),
    // Never on Vercel: dev mode also needs a localhost address.
    DEV_MODE: '',
  };
  return server.fetch(request, env);
}

export const GET = handle;
export const POST = handle;
export const HEAD = handle;
