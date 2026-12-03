import test from 'tape';
import { importPublicKey, signLicence } from '../../utils/licence';
import {
  buildLicence,
  Plan,
  planFor,
  RazorpayPayment,
  verifyWebhookSignature,
} from '../src/issue';

const plans: Plan[] = [
  { name: 'Standard (1 year)', amount: 600000, months: 12 },
  { name: 'Lifetime', amount: 2500000, months: 0 },
];

const payment = (values: Partial<RazorpayPayment> = {}): RazorpayPayment => ({
  id: 'pay_ABC',
  amount: 600000,
  currency: 'INR',
  status: 'captured',
  email: 'owner@example.com',
  created_at: Date.parse('2026-12-03T10:00:00Z') / 1000,
  notes: { business_name: 'Sharma Traders' },
  ...values,
});

async function keys() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey)
  );
  return {
    privateKey: pair.privateKey,
    publicKey: await importPublicKey(Buffer.from(raw).toString('base64url')),
  };
}

test('webhook signature is HMAC-SHA256 of the raw body', async (t) => {
  const body = '{"event":"payment.captured"}';
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('whsec'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = Buffer.from(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  ).toString('hex');
  t.ok(await verifyWebhookSignature(body, sig, 'whsec'), 'genuine');
  t.notOk(
    await verifyWebhookSignature(body + ' ', sig, 'whsec'),
    'body changed'
  );
  t.notOk(await verifyWebhookSignature(body, sig, 'other'), 'wrong secret');
  t.notOk(await verifyWebhookSignature(body, '', 'whsec'), 'missing');
});

test('plan comes from the amount paid, not from notes', (t) => {
  t.equal(planFor(payment(), plans).name, 'Standard (1 year)');
  t.throws(() => planFor(payment({ amount: 100 }), plans), /No plan/);
  t.throws(() => planFor(payment({ currency: 'USD' }), plans), /No plan/);
  t.end();
});

test('licence from a payment: term, lifetime, refunds, renewals', async (t) => {
  const { privateKey, publicKey } = await keys();

  const yearly = await buildLicence(payment(), plans, publicKey);
  t.deepEqual(
    yearly,
    {
      v: 1,
      id: 'pay_ABC',
      name: 'Sharma Traders',
      email: 'owner@example.com',
      plan: 'Standard (1 year)',
      issued: '2026-12-03',
      expires: '2027-12-02',
    },
    'one year, ending the day before the anniversary'
  );
  t.deepEqual(
    await buildLicence(payment(), plans, publicKey),
    yearly,
    'same payment gives the same licence (no database needed)'
  );

  const lifetime = await buildLicence(
    payment({ amount: 2500000 }),
    plans,
    publicKey
  );
  t.equal(lifetime.expires, null, 'lifetime has no end date');

  try {
    await buildLicence(payment({ status: 'refunded' }), plans, publicKey);
    t.fail('refunded payment issued a key');
  } catch (error) {
    t.match((error as Error).message, /refunded/, 'refunded payments refused');
  }

  const oldKey = await signLicence(
    { ...yearly, id: 'pay_OLD', expires: '2027-01-31' },
    privateKey
  );
  const renewed = await buildLicence(
    payment({ id: 'pay_NEW', notes: { renew_key: oldKey } }),
    plans,
    publicKey
  );
  t.equal(
    renewed.expires,
    '2028-01-31',
    'early renewal adds a year to the old end'
  );
  t.equal(renewed.name, 'owner@example.com', 'falls back to email for name');

  const forged = await buildLicence(
    payment({ notes: { renew_key: oldKey.slice(0, -4) + 'AAAA' } }),
    plans,
    publicKey
  );
  t.equal(forged.expires, '2027-12-02', 'a forged renewal key is ignored');
});
