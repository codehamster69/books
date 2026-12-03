import test from 'tape';
import { importPublicKey, signLicence } from '../../utils/licence';
import { buildLicence, hmac, Payment, Plan, planFor } from '../src/issue';
import { getProvider } from '../src/providers';
import { fromRazorpay, razorpay } from '../src/providers/razorpay';

const plans: Plan[] = [
  { name: 'Standard (1 year)', amount: 600000, months: 12 },
  { name: 'Lifetime', amount: 2500000, months: 0 },
];

const payment = (values: Partial<Payment> = {}): Payment => ({
  id: 'pay_ABC',
  amount: 600000,
  currency: 'INR',
  status: 'paid',
  email: 'owner@example.com',
  paidAt: Date.parse('2026-12-03T10:00:00Z') / 1000,
  fields: { business_name: 'Sharma Traders' },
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

test('Razorpay webhook: signature checked, captured payments translated', async (t) => {
  const entity = {
    id: 'pay_RZP',
    amount: 707882,
    currency: 'INR',
    status: 'captured',
    email: 'owner@example.com',
    created_at: 1764756000,
    notes: { business_name: 'Sharma Traders' },
  };
  const body = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity } },
  });
  const env = { RAZORPAY_WEBHOOK_SECRET: 'whsec' };
  const signed = (sig: string) => new Headers({ 'X-Razorpay-Signature': sig });
  const sig = await hmac(body, 'whsec', 'hex');

  t.deepEqual(
    await razorpay.parseWebhook(body, signed(sig), env),
    {
      id: 'pay_RZP',
      amount: 707882,
      currency: 'INR',
      status: 'paid',
      email: 'owner@example.com',
      paidAt: 1764756000,
      fields: { business_name: 'Sharma Traders' },
    },
    'genuine webhook gives a paid payment'
  );
  t.equal(
    await razorpay.parseWebhook(body + ' ', signed(sig), env),
    'bad-signature',
    'body changed'
  );
  t.equal(
    await razorpay.parseWebhook(body, signed(''), env),
    'bad-signature',
    'missing signature'
  );
  const other = JSON.stringify({ event: 'payment.failed', payload: {} });
  t.equal(
    await razorpay.parseWebhook(
      other,
      signed(await hmac(other, 'whsec', 'hex')),
      env
    ),
    null,
    'other events issue nothing'
  );
  t.equal(
    fromRazorpay({ ...entity, status: 'refunded', notes: [] }).status,
    'refunded'
  );
  t.equal(getProvider('Razorpay'), razorpay, 'provider chosen by name');
  t.throws(() => getProvider('nope'), /PAYMENT_PROVIDER/);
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
    payment({ id: 'pay_NEW', fields: { renew_key: oldKey } }),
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
    payment({ fields: { renew_key: oldKey.slice(0, -4) + 'AAAA' } }),
    plans,
    publicKey
  );
  t.equal(forged.expires, '2027-12-02', 'a forged renewal key is ignored');
});
