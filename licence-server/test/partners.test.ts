import { describe, expect, it } from 'vitest';
import { verifyLicence } from '../../utils/licence';
import {
  buyAndPay,
  buyer,
  call,
  publicKey,
  signIn,
  signInAdmin,
  uniqueEmail,
} from './helpers';

async function approvedPartner(commission_pct = 10, discount_pct = 20) {
  const email = uniqueEmail('partner');
  const cookie = await signIn(email);
  const applied = await call('/api/reseller/apply', {
    cookie,
    body: {
      company: 'Gupta Computers',
      phone: '9876500000',
      payout_details: 'UPI gupta@upi',
      note: 'Dealer',
    },
  });
  expect(applied.status).toBe(200);
  const admin = await signInAdmin();
  const me = await call('/api/admin/resellers', { cookie: admin });
  const row = me.data.resellers.find((r: any) => r.email === email);
  const ok = await call(`/api/admin/resellers/${row.user_id}`, {
    cookie: admin,
    body: { status: 'approved', commission_pct, discount_pct },
  });
  expect(ok.status).toBe(200);
  const dash = await call('/api/reseller', { cookie });
  return {
    cookie,
    email,
    userId: row.user_id as string,
    admin,
    dash: dash.data,
  };
}

describe('partners', () => {
  it('cannot act before approval', async () => {
    const cookie = await signIn(uniqueEmail());
    await call('/api/reseller/apply', {
      cookie,
      body: { company: 'X Co', phone: '9876500000' },
    });
    const alloc = await call('/api/reseller/allocate', {
      cookie,
      body: { email: uniqueEmail(), business_name: 'Cust' },
    });
    expect(alloc.status).toBe(403);
    const bulk = await call('/api/orders', {
      cookie,
      body: { kind: 'credits', plan_id: 'year', quantity: 2, ...buyer },
    });
    expect(bulk.status).toBe(403);
    expect(
      (await call('/api/reseller', { cookie })).data.reseller.referral_url
    ).toBeNull();
  });

  it('earns commission on sales through the referral link', async () => {
    const p = await approvedPartner(10, 20);
    const code = p.dash.reseller.code;
    const link = await call(`/r/${code}`);
    expect(link.status).toBe(302);
    const refCookie = (link.headers.get('Set-Cookie') ?? '').split(';')[0];
    expect(refCookie).toContain(code);

    const customer = await signIn(uniqueEmail('cust'), { cookie: refCookie });
    await buyAndPay(customer);
    const dash = (await call('/api/reseller', { cookie: p.cookie })).data;
    expect(dash.commissions).toHaveLength(1);
    expect(dash.commissions[0].amount).toBe(59990); // 10% of Rs 5,999
    expect(dash.commissions[0].status).toBe('pending');
    expect(dash.customers).toHaveLength(1);
    // A referred customer's key stays private to the customer.
    expect(dash.customers[0].key).toBeNull();

    // Admin pays it out.
    const list = await call('/api/admin/commissions', { cookie: p.admin });
    const mine = list.data.commissions.filter(
      (c: any) => c.reseller_email === p.email
    );
    const paid = await call('/api/admin/commissions/pay', {
      cookie: p.admin,
      body: { ids: mine.map((c: any) => c.id), payout_ref: 'UTR123456' },
    });
    expect(paid.data.changed).toBe(1);
    const after = (await call('/api/reseller', { cookie: p.cookie })).data;
    expect(after.commissions[0].status).toBe('paid');
  });

  it('does not credit a partner for their own purchase or an unknown code', async () => {
    const p = await approvedPartner();
    const self = await call(`/r/${p.dash.reseller.code}`);
    const ref = (self.headers.get('Set-Cookie') ?? '').split(';')[0];
    // Partner signs in again through their own link and buys.
    const cookie = await signIn(p.email, { cookie: ref });
    await buyAndPay(cookie);
    expect(
      (await call('/api/reseller', { cookie })).data.commissions
    ).toHaveLength(0);
    const unknown = await call('/r/ZZZZZZZZ');
    expect(unknown.headers.get('Set-Cookie')).toBeNull();
  });

  it('buys licences in bulk at the partner price and gives them to customers', async () => {
    const p = await approvedPartner(10, 20);
    const order = await call('/api/orders', {
      cookie: p.cookie,
      body: {
        kind: 'credits',
        plan_id: 'year',
        quantity: 3,
        ...buyer,
        business_name: 'Gupta Computers',
      },
    });
    expect(order.status).toBe(200);
    expect(order.data.total).toBe(3 * 479920 + Math.round(3 * 479920 * 0.18));
    await call(`/api/dev/pay/${order.data.order_id}`, {
      cookie: p.cookie,
      body: {},
    });
    let dash = (await call('/api/reseller', { cookie: p.cookie })).data;
    expect(dash.credits[0].available).toBe(3);
    // Bulk purchases earn no referral commission.
    expect(dash.commissions).toHaveLength(0);

    const customerEmail = uniqueEmail('shop');
    const alloc = await call('/api/reseller/allocate', {
      cookie: p.cookie,
      body: { email: customerEmail, business_name: 'Mehta Stores' },
    });
    expect(alloc.status).toBe(200);
    const key = await verifyLicence(alloc.data.licence.key, await publicKey());
    expect(key.name).toBe('Mehta Stores');
    expect(key.email).toBe(customerEmail);
    dash = (await call('/api/reseller', { cookie: p.cookie })).data;
    expect(dash.credits[0].available).toBe(2);

    // The customer sees it in their own account.
    const customer = await signIn(customerEmail);
    const mine = (await call('/api/me/licences', { cookie: customer })).data
      .licences;
    expect(mine.map((l: any) => l.id)).toContain(alloc.data.licence.id);

    // Renewal by the partner continues from the old end date.
    const renew = await call('/api/reseller/allocate', {
      cookie: p.cookie,
      body: {
        email: customerEmail,
        business_name: 'Mehta Stores',
        renew_licence_id: alloc.data.licence.id,
      },
    });
    expect(renew.status).toBe(200);
    expect(
      renew.data.licence.expires_date > alloc.data.licence.expires_date
    ).toBe(true);
  });

  it('allocates each unused licence once, even in parallel', async () => {
    const p = await approvedPartner();
    await call(`/api/admin/resellers/${p.userId}/credits`, {
      cookie: p.admin,
      body: { quantity: 1, plan_id: 'year', note: 'demo licence' },
    });
    const tries = await Promise.all(
      [1, 2, 3].map((i) =>
        call('/api/reseller/allocate', {
          cookie: p.cookie,
          body: { email: uniqueEmail(), business_name: `Shop ${i}` },
        })
      )
    );
    expect(tries.filter((t) => t.status === 200)).toHaveLength(1);
    expect(
      (await call('/api/reseller', { cookie: p.cookie })).data.customers
    ).toHaveLength(1);
  });

  it("cannot renew another partner's customer", async () => {
    const a = await approvedPartner();
    const b = await approvedPartner();
    for (const p of [a, b]) {
      await call(`/api/admin/resellers/${p.userId}/credits`, {
        cookie: p.admin,
        body: { quantity: 2, plan_id: 'year', note: 'demo licence' },
      });
    }
    const email = uniqueEmail();
    const alloc = await call('/api/reseller/allocate', {
      cookie: a.cookie,
      body: { email, business_name: 'Shop' },
    });
    const steal = await call('/api/reseller/allocate', {
      cookie: b.cookie,
      body: {
        email,
        business_name: 'Shop',
        renew_licence_id: alloc.data.licence.id,
      },
    });
    expect(steal.status).toBe(400);

    // Their own renewal works, and keeps a limit the admin raised.
    await call(`/api/admin/licences/${alloc.data.licence.id}/limit`, {
      cookie: a.admin,
      body: { max_devices: 7 },
    });
    const renewed = await call('/api/reseller/allocate', {
      cookie: a.cookie,
      body: {
        email,
        business_name: 'Shop',
        renew_licence_id: alloc.data.licence.id,
      },
    });
    expect(renewed.status).toBe(200);
    expect(renewed.data.licence.max_devices).toBe(7);
  });
});
