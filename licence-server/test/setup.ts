/**
 * A fresh libSQL database file and a throwaway signing key for each test
 * file, with the same settings the old wrangler.test.toml had.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import type { Env } from '../src/env';
import { migrate } from '../src/migrate';
import { libsqlDb } from '../src/sql';

const pair = generateKeyPairSync('ed25519');
const b64url = (b: Buffer) => b.toString('base64url');

const file = join(mkdtempSync(join(tmpdir(), 'ledra-test-')), 'test.db');
const DB = libsqlDb(createClient({ url: `file:${file}` }));
await migrate(DB);

export const testEnv: Env = {
  DB,
  LICENCE_PRIVATE_KEY: b64url(
    pair.privateKey.export({ format: 'der', type: 'pkcs8' })
  ),
  LICENCE_PUBLIC_KEY: b64url(
    pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  ),
  SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  RAZORPAY_KEY_ID: 'rzp_test_key',
  RAZORPAY_KEY_SECRET: 'test-razorpay-secret',
  RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret',
  CASHFREE_APP_ID: 'test-app',
  CASHFREE_SECRET_KEY: 'test-cashfree-secret',
  SITE_URL: 'http://localhost',
  PAYMENT_PROVIDER: 'fake',
  CASHFREE_ENV: 'sandbox',
  ADMIN_EMAILS: 'admin@example.com',
  MAIL_FROM: '',
  PLANS: '[{"id":"year","name":"Ledra (1 year)","price":599900,"months":12}]',
  GST_RATE: '18',
  SELLER:
    '{"name":"Ledra Test Seller","gstin":"27AAAAA0000A1Z5","state_code":"27","address":"Pune","email":"support@example.com"}',
  INVOICE_PREFIX: 'LED',
  DEV_MODE: '1',
};
(globalThis as { __ledraTestEnv?: Env }).__ledraTestEnv = testEnv;
