import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashKey } from '../../utils/licence';
import { parseCashfreeGstin } from '../src/gstin';
import { buyAndPay, call, signIn, uniqueEmail } from './helpers';

const GSTIN = '29AAICP2912R1ZR';
const cashfreeAnswer = {
  reference_id: 19,
  GSTIN,
  legal_name_of_business: 'UJJIVAN SMALL FINANCE BANK LIMITED',
  trade_name_of_business: 'UJJIVAN SMALL FINANCE BANK',
  date_of_registration: '2017-09-30',
  constitution_of_business: 'Public Limited Company',
  taxpayer_type: 'Regular',
  gst_in_status: 'Active',
  principal_place_address: 'First Floor 3512-DISPUR Prithivi Mansion',
  principal_place_split_address: {
    building_name: 'Prithivi Mansion',
    street: 'G.S. Road',
    location: 'Lachit Nagar',
    building_number: '3512-DISPUR',
    district: 'Guwahati',
    state: 'Assam',
    city: 'Dispur',
    flat_number: 'First Floor',
    pincode: '781007',
  },
  valid: true,
  message: 'GSTIN Exists',
};
const keys = {
  CASHFREE_VERIFY_CLIENT_ID: 'id',
  CASHFREE_VERIFY_CLIENT_SECRET: 'secret',
};

function mockCashfree(body: unknown, status = 200) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(JSON.stringify(body), { status })
    );
}

afterEach(() => vi.restoreAllMocks());

describe('GSTIN lookup', () => {
  it('maps Cashfree fields to Ledra fields', () => {
    const r = parseCashfreeGstin(cashfreeAnswer, GSTIN, 0);
    expect(r).toEqual({
      found: true,
      details: {
        gstin: GSTIN,
        legalName: 'UJJIVAN SMALL FINANCE BANK LIMITED',
        tradeName: 'UJJIVAN SMALL FINANCE BANK',
        status: 'Active',
        taxpayerType: 'Regular',
        constitution: 'Public Limited Company',
        registeredOn: '2017-09-30',
        address: {
          line1: 'First Floor, 3512-DISPUR, Prithivi Mansion',
          line2: 'G.S. Road, Lachit Nagar',
          city: 'Dispur',
          state: 'Assam',
          pincode: '781007',
        },
        checkedAt: '1970-01-01T00:00:00.000Z',
      },
    });
    expect(
      parseCashfreeGstin({ GSTIN, message: "GSTIN Doesn't Exist" }, GSTIN, 0)
    ).toEqual({ found: false, message: "GSTIN Doesn't Exist" });
  });

  it('serves licensed keys and caches the answer', async () => {
    const cookie = await signIn(uniqueEmail());
    await buyAndPay(cookie);
    const [licence] = (await call('/api/me/licences', { cookie })).data
      .licences;
    const key_hash = await hashKey(licence.key);
    const spy = mockCashfree(cashfreeAnswer);

    const body = { gstin: GSTIN, key_hash, machine: 'm-gstin-licensed-0001' };
    const first = await call('/api/app/gstin', {
      body,
      origin: null,
      env: keys,
    });
    expect(first.status).toBe(200);
    expect(first.data.found).toBe(true);
    expect(first.data.details.legalName).toBe(
      'UJJIVAN SMALL FINANCE BANK LIMITED'
    );
    const [url, init] = spy.mock.calls[0];
    expect(String(url)).toBe('https://sandbox.cashfree.com/verification/gstin');
    expect(JSON.parse(String(init?.body))).toEqual({ GSTIN });

    const again = await call('/api/app/gstin', {
      body,
      origin: null,
      env: keys,
    });
    expect(again.data.details.tradeName).toBe('UJJIVAN SMALL FINANCE BANK');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('refuses strangers, bad GSTINs, and says when it is not set up', async () => {
    mockCashfree(cashfreeAnswer);
    const stranger = await call('/api/app/gstin', {
      body: { gstin: GSTIN, machine: 'm-gstin-stranger-0001' },
      origin: null,
      env: keys,
    });
    expect(stranger.status).toBe(403);

    const machine = 'm-gstin-trial-000001';
    await call('/trial', { body: { machine }, origin: null });
    const bad = await call('/api/app/gstin', {
      body: { gstin: '29AAICP2912R1ZX', machine },
      origin: null,
      env: keys,
    });
    expect(bad.status).toBe(400);

    const off = await call('/api/app/gstin', {
      body: { gstin: '27AAPFU0939F1ZV', machine },
      origin: null,
    });
    expect(off.status).toBe(503);
    expect(off.data.error).toMatch(/not switched on/);
  });

  it('caches "not found" and reports provider errors', async () => {
    const machine = 'm-gstin-trial-000002';
    await call('/trial', { body: { machine }, origin: null });
    mockCashfree({ GSTIN: '27AAPFU0939F1ZV', message: "GSTIN Doesn't Exist" });
    const missing = await call('/api/app/gstin', {
      body: { gstin: '27AAPFU0939F1ZV', machine },
      origin: null,
      env: keys,
    });
    expect(missing.data).toEqual({
      found: false,
      message: "GSTIN Doesn't Exist",
    });

    vi.restoreAllMocks();
    mockCashfree(
      { type: 'rate_limit_error', code: 'too_many_requests_per_ip' },
      429
    );
    const busy = await call('/api/app/gstin', {
      body: { gstin: '24AAACC1206D1ZM', machine },
      origin: null,
      env: keys,
    });
    expect(busy.status).toBe(502);
    expect(busy.data.error).toMatch(/busy/);
  });
});
