import { describe, expect, it } from 'vitest';
import { verifyLicence } from '../../utils/licence';
import { hmacBase64 } from '../src/crypto';
import { fulfil } from '../src/orders';
import { indiaDate } from '../src/pricing';
import {
  buyAndPay,
  buyer,
  call,
  env,
  publicKey,
  signIn,
  uniqueEmail,
} from './helpers';

describe('buying a licence', () => {
  it('issues a key the app accepts, with an invoice', async () => {
    const email = uniqueEmail('buyer');
    const cookie = await signIn(email);
    const { orderId, total, pay } = await buyAndPay(cookie);
    expect(total).toBe(707882);
    expect(pay.data.result).toBe('fulfilled');

    const { data } = await call('/api/me/licences', { cookie });
    expect(data.licences).toHaveLength(1);
    const licence = await verifyLicence(
      data.licences[0].key,
      await publicKey()
    );
    expect(licence.name).toBe('Sharma Traders');
    expect(licence.email).toBe(email);
    expect(licence.plan).toBe('Ledra (1 year)');
    expect(licence.issued).toBe(indiaDate(Date.now()));

    const orders = await call('/api/me/orders', { cookie });
    expect(orders.data.orders[0].invoice_no).toMatch(/^LED\/\d\d-\d\d\/\d{5}$/);
    const invoice = await call(`/invoice/${orderId}`, { cookie });
    expect(invoice.status).toBe(200);
    expect(invoice.data).toContain('TAX INVOICE');
    expect(invoice.data).toContain('CGST @ 9%');
    expect(invoice.data).toContain('7,078.82');
  });

  it('fulfils a payment exactly once, even when two confirmations race', async () => {
    const cookie = await signIn(uniqueEmail());
    const order = await call('/api/orders', {
      cookie,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
    });
    const paid = {
      orderId: order.data.order_id,
      amount: 707882,
      currency: 'INR',
      ref: 'P1',
    };
    const results = await Promise.all([
      fulfil(env, paid, 't'),
      fulfil(env, paid, 't'),
      fulfil(env, paid, 't'),
    ]);
    expect(results.filter((r) => r === 'fulfilled')).toHaveLength(1);
    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM licences WHERE order_id = ?'
    )
      .bind(order.data.order_id)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
    const invoices = await env.DB.prepare(
      'SELECT invoice_no FROM orders WHERE invoice_no IS NOT NULL'
    ).all<{
      invoice_no: string;
    }>();
    const numbers = invoices.results.map((r) => r.invoice_no);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('refuses a payment of the wrong amount', async () => {
    const cookie = await signIn(uniqueEmail());
    const order = await call('/api/orders', {
      cookie,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
    });
    const r = await fulfil(
      env,
      { orderId: order.data.order_id, amount: 100, currency: 'INR', ref: 'X' },
      't'
    );
    expect(r).toBe('mismatch');
    expect(
      (await call('/api/me/licences', { cookie })).data.licences
    ).toHaveLength(0);
  });

  it('ignores prices sent by the browser', async () => {
    const cookie = await signIn(uniqueEmail());
    const order = await call('/api/orders', {
      cookie,
      body: {
        kind: 'licence',
        plan_id: 'year',
        ...buyer,
        total: 100,
        amount: 100,
        quantity: 50,
      },
    });
    expect(order.data.total).toBe(707882);
  });

  it('validates buyer details', async () => {
    const cookie = await signIn(uniqueEmail());
    const bad = async (patch: Record<string, unknown>) =>
      (
        await call('/api/orders', {
          cookie,
          body: { kind: 'licence', plan_id: 'year', ...buyer, ...patch },
        })
      ).status;
    expect(await bad({ phone: '12345' })).toBe(400);
    expect(await bad({ state_code: '99' })).toBe(400);
    expect(await bad({ gstin: '24AAAAA0000A1Z5' })).toBe(400); // GSTIN from another state
    expect(await bad({ plan_id: 'lifetime' })).toBe(400);
    expect(await bad({ kind: 'credits', quantity: 5 })).toBe(403); // not a partner
    expect(await bad({ business_name: 'x'.repeat(500) })).toBe(400);
  });

  it('charges IGST outside the seller state and prints it', async () => {
    const cookie = await signIn(uniqueEmail());
    const { orderId } = await buyAndPay(cookie, {
      state_code: '24',
      gstin: '24AAAAA0000A1Z5',
    });
    const invoice = await call(`/invoice/${orderId}`, { cookie });
    expect(invoice.data).toContain('IGST @ 18%');
    expect(invoice.data).toContain('24AAAAA0000A1Z5');
  });

  it('renews from the end of the current key, and only your own key', async () => {
    const cookie = await signIn(uniqueEmail());
    await buyAndPay(cookie);
    const first = (await call('/api/me/licences', { cookie })).data.licences[0];
    await buyAndPay(cookie, { kind: 'renewal', renew_licence_id: first.id });
    const list = (await call('/api/me/licences', { cookie })).data.licences;
    const renewed = list.find((l: any) => l.renews_id === first.id);
    const year2 = await verifyLicence(renewed.key, await publicKey());
    const start = new Date(`${first.expires_date}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() + 1);
    expect(year2.expires! > first.expires_date).toBe(true);
    expect(list.find((l: any) => l.id === first.id).renewed_by).toBe(
      renewed.id
    );

    // Renewing the old key again extends the newest one, never overlaps.
    await buyAndPay(cookie, { kind: 'renewal', renew_licence_id: first.id });
    const all = (await call('/api/me/licences', { cookie })).data.licences;
    const third = all.find((l: any) => l.renews_id === renewed.id);
    expect(third.expires_date > renewed.expires_date).toBe(true);

    const other = await signIn(uniqueEmail());
    const steal = await call('/api/orders', {
      cookie: other,
      body: {
        kind: 'renewal',
        plan_id: 'year',
        renew_licence_id: first.id,
        ...buyer,
      },
    });
    expect(steal.status).toBe(400);
  });

  it("hides other people's orders and invoices", async () => {
    const a = await signIn(uniqueEmail());
    const { orderId } = await buyAndPay(a);
    const b = await signIn(uniqueEmail());
    expect((await call(`/invoice/${orderId}`, { cookie: b })).status).toBe(404);
    // Someone else holding the order id sees only whether it is paid.
    const other = await call(`/api/orders/${orderId}`, { cookie: b });
    expect(other.status).toBe(200);
    expect(other.data).toEqual({
      order: { id: orderId, status: 'paid' },
      email: expect.stringMatching(/^\w{2}\*\*\*@example\.com$/),
      mine: false,
    });
    expect(JSON.stringify(other.data)).not.toContain('Sharma');
    expect((await call('/api/orders/NOSUCHORDER1', { cookie: b })).status).toBe(
      404
    );
    expect(
      (await call(`/api/dev/pay/${orderId}`, { cookie: b, body: {} })).status
    ).toBe(404);
    expect((await call(`/invoice/${orderId}`)).status).toBe(401);
  });

  it('turns the pretend payment route off outside local development', async () => {
    const cookie = await signIn(uniqueEmail());
    const order = await call('/api/orders', {
      cookie,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
    });
    const res = await call(`/api/dev/pay/${order.data.order_id}`, {
      cookie,
      body: {},
      env: { DEV_MODE: '' },
    });
    expect(res.status).toBe(404);
    // And the fake provider cannot be used at all.
    const order2 = await call('/api/orders', {
      cookie,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
      env: { DEV_MODE: '' },
    });
    expect(order2.status).toBe(500);
  });
});

describe('Cashfree webhook', () => {
  const cf = { PAYMENT_PROVIDER: 'cashfree' };

  async function webhook(
    orderId: string,
    amountRupees: number,
    opts: { secret?: string; tamper?: boolean } = {}
  ) {
    const body = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: {
          order_id: orderId,
          order_amount: amountRupees,
          order_currency: 'INR',
        },
        payment: {
          cf_payment_id: 5114910,
          payment_status: 'SUCCESS',
          payment_amount: amountRupees,
          payment_currency: 'INR',
        },
      },
    });
    const ts = String(Date.now());
    const signature = await hmacBase64(
      ts + body,
      opts.secret ?? 'test-cashfree-secret'
    );
    return call('/api/webhooks/cashfree', {
      body: opts.tamper ? body.replace(String(amountRupees), '1') : body,
      origin: null,
      headers: { 'x-webhook-signature': signature, 'x-webhook-timestamp': ts },
      env: cf,
    });
  }

  async function openOrder() {
    const cookie = await signIn(uniqueEmail());
    const order = await call('/api/orders', {
      cookie,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
    });
    return { cookie, id: order.data.order_id as string };
  }

  it('issues the key on a genuine webhook, once', async () => {
    const { cookie, id } = await openOrder();
    const res = await webhook(id, 7078.82);
    expect(res.status).toBe(200);
    expect(res.data.result).toBe('fulfilled');
    expect((await webhook(id, 7078.82)).data.result).toBe('already');
    expect(
      (await call('/api/me/licences', { cookie })).data.licences
    ).toHaveLength(1);
  });

  it('rejects forged or altered webhooks', async () => {
    const { cookie, id } = await openOrder();
    expect((await webhook(id, 7078.82, { secret: 'guess' })).status).toBe(401);
    expect((await webhook(id, 7078.82, { tamper: true })).status).toBe(401);
    const unsigned = await call('/api/webhooks/cashfree', {
      body: '{}',
      origin: null,
      env: cf,
    });
    expect(unsigned.status).toBe(401);
    expect(
      (await call('/api/me/licences', { cookie })).data.licences
    ).toHaveLength(0);
  });

  it('does not issue a key for a short payment', async () => {
    const { cookie, id } = await openOrder();
    expect((await webhook(id, 1)).data.result).toBe('mismatch');
    expect(
      (await call('/api/me/licences', { cookie })).data.licences
    ).toHaveLength(0);
  });

  it('only listens to the configured provider', async () => {
    const res = await call('/api/webhooks/cashfree', {
      body: '{}',
      origin: null,
    });
    expect(res.status).toBe(404);
  });
});

describe('production safety', () => {
  it('refuses orders when the seller is not set up or Cashfree is in test mode', async () => {
    const cookie = await signIn(uniqueEmail());
    const body = { kind: 'licence', plan_id: 'year', ...buyer };
    const noSeller = await call('/api/orders', {
      cookie,
      body,
      env: {
        DEV_MODE: '',
        PAYMENT_PROVIDER: 'cashfree',
        CASHFREE_ENV: 'production',
        SELLER: '{"name":"","gstin":"","state_code":""}',
      },
    });
    expect(noSeller.status).toBe(500);
    const sandbox = await call('/api/orders', {
      cookie,
      body,
      env: {
        DEV_MODE: '',
        PAYMENT_PROVIDER: 'cashfree',
        CASHFREE_ENV: 'sandbox',
      },
    });
    expect(sandbox.status).toBe(500);
    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM orders WHERE user_id = (SELECT id FROM users WHERE email = ?)'
    )
      .bind((await call('/api/me', { cookie })).data.user.email)
      .first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it('prints invoices as they were when sold', async () => {
    const cookie = await signIn(uniqueEmail());
    const { orderId } = await buyAndPay(cookie);
    const later = await call(`/invoice/${orderId}`, {
      cookie,
      env: {
        SELLER:
          '{"name":"Renamed Co","gstin":"29AAAAA0000A1Z5","state_code":"29","address":"x","email":"x@y.z"}',
        GST_RATE: '28',
      },
    });
    expect(later.data).not.toContain('Renamed Co');
    expect(later.data).toContain('CGST @ 9%');
  });
});

describe('selling without a GSTIN', () => {
  const unregistered = {
    SELLER:
      '{"name":"Test Individual","gstin":"","state_code":"08","address":"Singhana, Rajasthan","email":"support@example.com"}',
  };

  it('charges no GST and issues a plain receipt', async () => {
    const cookie = await signIn(uniqueEmail());
    const order = await call('/api/orders', {
      cookie,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
      env: unregistered,
    });
    expect(order.status).toBe(200);
    expect(order.data.total).toBe(599900);
    const pay = await call(`/api/dev/pay/${order.data.order_id}`, {
      cookie,
      body: {},
      env: unregistered,
    });
    expect(pay.data.result).toBe('fulfilled');
    const doc = await call(`/invoice/${order.data.order_id}`, {
      cookie,
      env: unregistered,
    });
    expect(doc.data).toContain('<h1>RECEIPT</h1>');
    expect(doc.data).not.toContain('GST @');
    expect(doc.data).not.toContain('TAX INVOICE');
    expect(doc.data).toContain('not registered under GST');
    expect(doc.data).toContain('5,999.00');
  });

  it('takes live orders without a GSTIN but not without a name', async () => {
    const cookie = await signIn(uniqueEmail());
    const body = { kind: 'licence', plan_id: 'year', ...buyer };
    const live = {
      DEV_MODE: '',
      PAYMENT_PROVIDER: 'razorpay',
      ALLOW_SANDBOX: '1',
    };
    expect(
      (
        await call('/api/orders', {
          cookie,
          body,
          env: {
            ...live,
            SELLER: '{"name":"","gstin":"","state_code":"08"}',
          },
        })
      ).status
    ).toBe(500);
    // A GSTIN from another state than the one given is a setup mistake.
    expect(
      (
        await call('/api/orders', {
          cookie,
          body,
          env: {
            ...live,
            SELLER: '{"name":"X","gstin":"27AAAAA0000A1Z5","state_code":"08"}',
          },
        })
      ).status
    ).toBe(500);
  });
});
