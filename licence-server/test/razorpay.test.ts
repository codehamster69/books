import { afterEach, describe, expect, it, vi } from 'vitest';
import { hmacHex } from '../src/crypto';
import { buyer, call, env, signIn, uniqueEmail } from './helpers';

const rz = { PAYMENT_PROVIDER: 'razorpay' };

/**
 * A stand-in for api.razorpay.com: remembers the orders it opened and
 * answers the payments list with whatever `payments` holds.
 */
function fakeRazorpay() {
  const opened: {
    id: string;
    amount: number;
    receipt: string;
    auth: string;
  }[] = [];
  const payments: Record<string, unknown[]> = {};
  let n = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      const auth = new Headers(init.headers).get('Authorization') ?? '';
      if (
        url === 'https://api.razorpay.com/v1/orders' &&
        init.method === 'POST'
      ) {
        const body = JSON.parse(String(init.body));
        const id = `order_T${++n}${Date.now()}`;
        opened.push({ id, amount: body.amount, receipt: body.receipt, auth });
        return Response.json({ id, amount: body.amount, currency: 'INR' });
      }
      const m = url.match(/\/v1\/orders\/(order_\w+)\/payments$/);
      if (m) {
        return Response.json({ items: payments[m[1]] ?? [] });
      }
      return new Response('{}', { status: 404 });
    })
  );
  return { opened, payments };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openOrder(rzp: ReturnType<typeof fakeRazorpay>) {
  const cookie = await signIn(uniqueEmail());
  const order = await call('/api/orders', {
    cookie,
    body: { kind: 'licence', plan_id: 'year', ...buyer },
    env: rz,
  });
  expect(order.status).toBe(200);
  const opened = rzp.opened.at(-1)!;
  return {
    cookie,
    id: order.data.order_id as string,
    total: order.data.total as number,
    checkout: order.data.checkout,
    rzpOrder: opened.id,
  };
}

async function webhook(
  receipt: string,
  rzpOrder: string,
  amount: number,
  opts: {
    secret?: string;
    tamper?: boolean;
    event?: string;
    status?: string;
    paymentOrder?: string;
  } = {}
) {
  const body = JSON.stringify({
    entity: 'event',
    event: opts.event ?? 'order.paid',
    payload: {
      payment: {
        entity: {
          id: 'pay_TEST123',
          order_id: opts.paymentOrder ?? rzpOrder,
          amount,
          currency: 'INR',
          status: opts.status ?? 'captured',
        },
      },
      order: {
        entity: { id: rzpOrder, receipt, amount, status: 'paid' },
      },
    },
  });
  const signature = await hmacHex(body, opts.secret ?? 'test-webhook-secret');
  return call('/api/webhooks/razorpay', {
    body: opts.tamper
      ? body.replace(`"amount":${amount}`, '"amount":100')
      : body,
    origin: null,
    headers: { 'X-Razorpay-Signature': signature },
    env: rz,
  });
}

const licenceCount = async (cookie: string) =>
  (await call('/api/me/licences', { cookie })).data.licences.length;

describe('Razorpay', () => {
  it('opens an order for the exact amount, with our id as receipt', async () => {
    const rzp = fakeRazorpay();
    const o = await openOrder(rzp);
    const opened = rzp.opened.at(-1)!;
    expect(opened.amount).toBe(o.total);
    expect(opened.receipt).toBe(o.id);
    expect(opened.auth).toBe(
      `Basic ${btoa('rzp_test_key:test-razorpay-secret')}`
    );
    expect(o.checkout).toMatchObject({
      provider: 'razorpay',
      key: 'rzp_test_key',
      order_id: o.rzpOrder,
      amount: o.total,
      currency: 'INR',
    });
    // The secret never reaches the browser.
    expect(JSON.stringify(o.checkout)).not.toContain('test-razorpay-secret');
  });

  it('issues the key on a genuine order.paid webhook, once', async () => {
    const rzp = fakeRazorpay();
    const o = await openOrder(rzp);
    const res = await webhook(o.id, o.rzpOrder, o.total);
    expect(res.status).toBe(200);
    expect(res.data.result).toBe('fulfilled');
    expect((await webhook(o.id, o.rzpOrder, o.total)).data.result).toBe(
      'already'
    );
    expect(await licenceCount(o.cookie)).toBe(1);
    const order = await env.DB.prepare(
      'SELECT payment_ref FROM orders WHERE id = ?'
    )
      .bind(o.id)
      .first<{ payment_ref: string }>();
    expect(order?.payment_ref).toBe('pay_TEST123');
  });

  it('rejects forged, altered and unsigned webhooks', async () => {
    const rzp = fakeRazorpay();
    const o = await openOrder(rzp);
    expect(
      (await webhook(o.id, o.rzpOrder, o.total, { secret: 'guess' })).status
    ).toBe(401);
    expect(
      (await webhook(o.id, o.rzpOrder, o.total, { tamper: true })).status
    ).toBe(401);
    const unsigned = await call('/api/webhooks/razorpay', {
      body: '{}',
      origin: null,
      env: rz,
    });
    expect(unsigned.status).toBe(401);
    // No webhook secret configured: nothing is trusted.
    const noSecret = await call('/api/webhooks/razorpay', {
      body: '{}',
      origin: null,
      headers: { 'X-Razorpay-Signature': 'x' },
      env: { ...rz, RAZORPAY_WEBHOOK_SECRET: '' },
    });
    expect(noSecret.status).toBe(401);
    expect(await licenceCount(o.cookie)).toBe(0);
  });

  it('issues nothing for a short payment, an uncaptured one, or another order', async () => {
    const rzp = fakeRazorpay();
    const o = await openOrder(rzp);
    expect((await webhook(o.id, o.rzpOrder, 100)).data.result).toBe('mismatch');
    expect(
      (await webhook(o.id, o.rzpOrder, o.total, { status: 'authorized' })).data
        .result
    ).toBe('ignored');
    expect(
      (await webhook(o.id, o.rzpOrder, o.total, { event: 'payment.failed' }))
        .data.result
    ).toBe('ignored');
    // A real payment for a different Razorpay order, with our receipt.
    expect(
      (
        await webhook(o.id, 'order_OTHER', o.total, {
          paymentOrder: 'order_OTHER',
        })
      ).data.result
    ).toBe('mismatch');
    expect(await licenceCount(o.cookie)).toBe(0);
  });

  it('fulfils when the buyer returns, if the webhook is late', async () => {
    const rzp = fakeRazorpay();
    const o = await openOrder(rzp);
    const poll = () =>
      call(`/api/orders/${o.id}`, { cookie: o.cookie, env: rz });
    expect((await poll()).data.order.status).toBe('created');
    rzp.payments[o.rzpOrder] = [
      {
        id: 'pay_F',
        order_id: o.rzpOrder,
        amount: o.total,
        currency: 'INR',
        status: 'failed',
      },
    ];
    expect((await poll()).data.order.status).toBe('created');
    rzp.payments[o.rzpOrder].push({
      id: 'pay_OK',
      order_id: o.rzpOrder,
      amount: o.total,
      currency: 'INR',
      status: 'captured',
    });
    const done = await poll();
    expect(done.data.order.status).toBe('paid');
    expect(done.data.order.invoice_no).toMatch(/^LED\/\d{2}-\d{2}\/\d{5}$/);
    expect(await licenceCount(o.cookie)).toBe(1);
  });

  it('refuses live orders with test keys unless testing is allowed', async () => {
    fakeRazorpay();
    const cookie = await signIn(uniqueEmail());
    const body = { kind: 'licence', plan_id: 'year', ...buyer };
    const live = { ...rz, DEV_MODE: '' };
    expect(
      (await call('/api/orders', { cookie, body, env: live })).status
    ).toBe(500);
    expect(
      (
        await call('/api/orders', {
          cookie,
          body,
          env: { ...live, ALLOW_SANDBOX: '1' },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await call('/api/orders', {
          cookie,
          body,
          env: { ...live, RAZORPAY_KEY_ID: 'rzp_live_key' },
        })
      ).status
    ).toBe(200);
  });
});

describe('buying without an account', () => {
  it('takes an order by email and emails the key to that account', async () => {
    const rzp = fakeRazorpay();
    const email = uniqueEmail('guest');
    const order = await call('/api/orders', {
      body: { kind: 'licence', plan_id: 'year', email, ...buyer },
      env: rz,
    });
    expect(order.status).toBe(200);
    const id = order.data.order_id as string;
    expect(rzp.opened.at(-1)!.receipt).toBe(id);
    expect(
      (await webhook(id, rzp.opened.at(-1)!.id, order.data.total)).data.result
    ).toBe('fulfilled');
    // Without signing in: only the status, and a masked email.
    const status = await call(`/api/orders/${id}`, { env: rz });
    expect(status.data).toEqual({
      order: { id, status: 'paid' },
      email: expect.stringMatching(/^gu\*\*\*@example\.com$/),
      mine: false,
    });
    // Signing in with that email later shows the key.
    const cookie = await signIn(email);
    expect(await licenceCount(cookie)).toBe(1);
    expect((await call(`/api/orders/${id}`, { cookie })).data.mine).toBe(true);
  });

  it('needs an email, and an account for renewals and partner licences', async () => {
    fakeRazorpay();
    const base = { plan_id: 'year', ...buyer };
    expect(
      (
        await call('/api/orders', {
          body: { kind: 'licence', ...base },
          env: rz,
        })
      ).status
    ).toBe(400);
    for (const kind of ['renewal', 'credits']) {
      const res = await call('/api/orders', {
        body: { kind, email: uniqueEmail(), ...base },
        env: rz,
      });
      expect(res.status).toBe(401);
    }
  });

  it('refuses cross-site order requests', async () => {
    fakeRazorpay();
    const res = await call('/api/orders', {
      body: {
        kind: 'licence',
        plan_id: 'year',
        email: uniqueEmail(),
        ...buyer,
      },
      origin: 'https://evil.example',
      env: rz,
    });
    expect(res.status).toBe(403);
  });
});

describe('buying for an existing account without signing in', () => {
  it("can't change that account's referrer or saved details", async () => {
    fakeRazorpay();
    const email = uniqueEmail('owner');
    const owner = await signIn(email);
    await call('/api/me', {
      cookie: owner,
      body: { business_name: 'Owner Co', phone: '9123456789' },
    });
    // A partner's referral cookie on the stranger's browser.
    const partner = await env.DB.prepare(
      "INSERT INTO users (id, email, created_at) VALUES ('UPARTNERX1', ?, 0)"
    )
      .bind(uniqueEmail('partner'))
      .run();
    expect(partner.meta.changes).toBe(1);
    await env.DB.prepare(
      "INSERT INTO resellers (user_id, code, status, created_at) VALUES ('UPARTNERX1', 'PARTNERX1', 'approved', 0)"
    ).run();
    const res = await call('/api/orders', {
      body: {
        kind: 'licence',
        plan_id: 'year',
        email,
        ...buyer,
        business_name: 'Hijacked',
      },
      headers: { Cookie: 'ledra_ref=PARTNERX1' },
      env: rz,
    });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare(
      'SELECT business_name, referred_by FROM users WHERE email = ?'
    )
      .bind(email)
      .first<{ business_name: string; referred_by: string | null }>();
    expect(row).toEqual({ business_name: 'Owner Co', referred_by: null });
  });

  it("doesn't use up the owner's own order limit", async () => {
    fakeRazorpay();
    const email = uniqueEmail('busy');
    const owner = await signIn(email);
    for (let i = 0; i < 6; i++) {
      await call('/api/orders', {
        body: { kind: 'licence', plan_id: 'year', email, ...buyer },
        headers: { 'x-real-ip': `203.0.113.${i}` },
        env: rz,
      });
    }
    const mine = await call('/api/orders', {
      cookie: owner,
      body: { kind: 'licence', plan_id: 'year', ...buyer },
      env: rz,
    });
    expect(mine.status).toBe(200);
  });
});

describe('rate limit keys', async () => {
  const { rateKey } = await import('../src/http');
  it('groups IPv6 by /64 and keeps IPv4 whole', () => {
    expect(rateKey('203.0.113.7')).toBe('203.0.113.7');
    expect(rateKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(rateKey('2001:0db8:0001:0002:ffff:0:0:9')).toBe('2001:db8:1:2::/64');
    expect(rateKey('2001:db8::5')).toBe('2001:db8:0:0::/64');
  });
});
