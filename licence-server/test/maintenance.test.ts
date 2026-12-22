import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buyer, call, env, signIn, signInAdmin, uniqueEmail } from './helpers';

const rz = { PAYMENT_PROVIDER: 'razorpay' };

/** api.razorpay.com with orders, their payments, and refunds. */
function fakeRazorpay() {
  const amounts: Record<string, number> = {};
  const payments: Record<string, Record<string, unknown>> = {};
  let n = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = String(input).replace('https://api.razorpay.com/v1', '');
      if (path === '/orders') {
        const { amount } = JSON.parse(String(init.body));
        const id = `order_M${++n}${Date.now()}`;
        amounts[id] = amount;
        return Response.json({ id, amount, currency: 'INR' });
      }
      const order = path.match(/^\/orders\/(\w+)\/payments$/);
      if (order) {
        return Response.json({
          items: Object.values(payments).filter((p) => p.order_id === order[1]),
        });
      }
      const payment = path.match(/^\/payments\/(\w+)$/);
      if (payment && payments[payment[1]]) {
        return Response.json(payments[payment[1]]);
      }
      if (path.startsWith('https://api.resend.com')) {
        throw new Error('mail is down');
      }
      return Response.json({}, { status: 404 });
    })
  );
  return {
    payments,
    pay(orderId: string) {
      const id = `pay_M${++n}${Date.now()}`;
      payments[id] = {
        id,
        order_id: orderId,
        amount: amounts[orderId],
        currency: 'INR',
        status: 'captured',
      };
      return id;
    },
  };
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM rate_limits').run();
});
afterEach(() => vi.unstubAllGlobals());

async function order(cookie: string, body: Record<string, unknown> = {}) {
  const res = await call('/api/orders', {
    cookie,
    body: { kind: 'licence', plan_id: 'year', ...buyer, ...body },
    env: rz,
  });
  expect(res.status).toBe(200);
  return res.data as {
    order_id: string;
    checkout: { order_id: string };
  };
}

const licences = async (cookie: string, provider = {}) =>
  (await call('/api/me/licences', { cookie, env: provider })).data
    .licences as any[];

const daily = async (extra = {}) => {
  await env.DB.prepare(
    "DELETE FROM rate_limits WHERE key = 'cron:daily'"
  ).run();
  return call('/api/cron/daily', { env: { ...rz, ...extra } });
};

describe('daily upkeep', () => {
  it('gives a key to a buyer who paid and closed the browser', async () => {
    const rzp = fakeRazorpay();
    const cookie = await signIn(uniqueEmail());
    const paid = await order(cookie);
    await order(cookie); // opened, never paid
    rzp.pay(paid.checkout.order_id);
    expect(await licences(cookie)).toHaveLength(0);

    const run = await daily();
    expect(run.status).toBe(200);
    expect(await licences(cookie)).toHaveLength(1);
    await daily();
    expect(await licences(cookie)).toHaveLength(1);
  });

  it('also finishes the order when the buyer opens their account', async () => {
    const rzp = fakeRazorpay();
    const cookie = await signIn(uniqueEmail());
    const other = await signIn(uniqueEmail());
    rzp.pay((await order(cookie)).checkout.order_id);
    expect(await licences(other, rz)).toHaveLength(0);
    expect(await licences(cookie, rz)).toHaveLength(1);
  });

  it('issues the key even when the mail service is down', async () => {
    const rzp = fakeRazorpay();
    const cookie = await signIn(uniqueEmail());
    const o = await order(cookie);
    rzp.pay(o.checkout.order_id);
    const back = await call(`/api/orders/${o.order_id}`, {
      cookie,
      env: { ...rz, RESEND_API_KEY: 'x', MAIL_FROM: 'a@b.co' },
    });
    expect(back.status).toBe(200);
    expect(back.data.order.status).toBe('paid');
  });

  it('withdraws a refunded key, and a refunded year is not renewed on', async () => {
    const rzp = fakeRazorpay();
    const cookie = await signIn(uniqueEmail());
    rzp.pay((await order(cookie)).checkout.order_id);
    const [first] = await licences(cookie, rz);

    const renew = { kind: 'renewal', renew_licence_id: first.id };
    const refunded = rzp.pay((await order(cookie, renew)).checkout.order_id);
    const second = (await licences(cookie, rz)).find((l) => l.id !== first.id);
    expect(second.renews_id).toBe(first.id);

    await daily();
    expect((await licences(cookie)).some((l) => l.revoked)).toBe(false);
    rzp.payments[refunded].status = 'refunded';
    await daily();
    const after = await licences(cookie);
    expect(after.find((l) => l.id === second.id).revoked).toBe(true);
    expect(after.find((l) => l.id === first.id)).toMatchObject({
      revoked: false,
      renewed_by: null,
    });

    rzp.pay((await order(cookie, renew)).checkout.order_id);
    const third = (await licences(cookie, rz)).find(
      (l) => l.id !== first.id && l.id !== second.id
    );
    expect(third.expires_date).toBe(second.expires_date);
  });

  it('an admin can withdraw a renewal and give it back in place', async () => {
    const rzp = fakeRazorpay();
    const cookie = await signIn(uniqueEmail());
    rzp.pay((await order(cookie)).checkout.order_id);
    const [first] = await licences(cookie, rz);
    rzp.pay(
      (await order(cookie, { kind: 'renewal', renew_licence_id: first.id }))
        .checkout.order_id
    );
    const second = (await licences(cookie, rz)).find((l) => l.id !== first.id);
    const admin = await signInAdmin();
    const renewedBy = async () =>
      (await licences(cookie)).find((l) => l.id === first.id).renewed_by;
    await call(`/api/admin/licences/${second.id}/revoke`, {
      cookie: admin,
      body: { reason: 'dispute' },
    });
    expect(await renewedBy()).toBe(null);
    await call(`/api/admin/licences/${second.id}/unrevoke`, {
      cookie: admin,
      body: {},
    });
    expect(await renewedBy()).toBe(second.id);
  });

  it('runs at most once in ten minutes and drops old rate-limit rows', async () => {
    fakeRazorpay();
    await env.DB.prepare(
      "INSERT INTO rate_limits (key, window_start, count) VALUES ('old', 1, 1)"
    ).run();
    expect((await daily()).status).toBe(200);
    expect(
      await env.DB.prepare(
        "SELECT 1 FROM rate_limits WHERE key = 'old'"
      ).first()
    ).toBe(null);
    expect((await call('/api/cron/daily', { env: rz })).status).toBe(429);
  });
});
