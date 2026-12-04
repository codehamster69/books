import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashKey, verifyCheckin, verifyTrial } from '../../utils/licence';
import {
  buyAndPay,
  call,
  publicKey,
  signIn,
  signInAdmin,
  uniqueEmail,
} from './helpers';

const machine = 'm-0123456789abcdef0123';

describe('desktop app endpoints', () => {
  it('gives each computer one trial start', async () => {
    const first = await call('/trial', { body: { machine }, origin: null });
    const again = await call('/trial', { body: { machine }, origin: null });
    const key = await publicKey();
    const a = await verifyTrial(first.data.token, machine, key);
    const b = await verifyTrial(again.data.token, machine, key);
    expect(a).toBeTruthy();
    expect(b).toBe(a);
    expect(
      (await call('/trial', { body: { machine: 'short' }, origin: null }))
        .status
    ).toBe(400);
  });

  it('records devices and reports withdrawn keys, signed', async () => {
    const cookie = await signIn(uniqueEmail());
    await buyAndPay(cookie);
    const [licence] = (await call('/api/me/licences', { cookie })).data
      .licences;
    const key_hash = await hashKey(licence.key);

    const res = await call('/api/app/checkin', {
      body: {
        key_hash,
        machine,
        nonce: 'n-first-0123456789',
        name: "Rohan's laptop",
        version: '1.0.0',
      },
      origin: null,
    });
    expect(res.data.known).toBe(true);
    const n1 = { id: licence.id, machine, nonce: 'n-first-0123456789' };
    const ok = await verifyCheckin(res.data.token, n1, await publicKey());
    expect(ok?.revoked).toBe(false);

    let mine = (await call('/api/me/licences', { cookie })).data.licences[0];
    expect(mine.devices).toHaveLength(1);
    expect(mine.devices[0].name).toBe("Rohan's laptop");

    // Hide it from the list.
    const hidden = await call('/api/me/devices/hide', {
      cookie,
      body: { licence_id: licence.id, machine },
    });
    expect(hidden.status).toBe(200);
    mine = (await call('/api/me/licences', { cookie })).data.licences[0];
    expect(mine.devices).toHaveLength(0);
    // Someone else cannot touch it.
    const other = await signIn(uniqueEmail());
    expect(
      (
        await call('/api/me/devices/hide', {
          cookie: other,
          body: { licence_id: licence.id, machine },
        })
      ).status
    ).toBe(404);

    // Admin withdraws the key (refund).
    const admin = await signInAdmin();
    const revoked = await call(`/api/admin/licences/${licence.id}/revoke`, {
      cookie: admin,
      body: { reason: 'refund' },
    });
    expect(revoked.status).toBe(200);
    const after = await call('/api/app/checkin', {
      body: { key_hash, machine, nonce: 'n-second-0123456789' },
      origin: null,
    });
    const n2 = { id: licence.id, machine, nonce: 'n-second-0123456789' };
    const record = await verifyCheckin(after.data.token, n2, await publicKey());
    expect(record?.revoked).toBe(true);
    expect((await call('/api/revoked')).data.revoked).toContain(licence.id);
    // The withdrawn key is no longer shown to the customer.
    expect(
      (await call('/api/me/licences', { cookie })).data.licences[0].key
    ).toBeNull();
    // A token for one licence cannot be replayed for another.
    expect(
      await verifyCheckin(
        after.data.token,
        { ...n2, id: 'LOTHER' },
        await publicKey()
      )
    ).toBeNull();
    // An old answer (other nonce) cannot be replayed.
    expect(
      await verifyCheckin(res.data.token, n2, await publicKey())
    ).toBeNull();
  });

  it('ignores keys it does not know', async () => {
    const res = await call('/api/app/checkin', {
      body: { key_hash: 'a'.repeat(64), machine, nonce: 'n-0123456789abcdef' },
      origin: null,
    });
    expect(res.data).toEqual({ known: false });
  });
});

describe('admin', () => {
  it('issues a key by hand and records it in the audit trail', async () => {
    const admin = await signInAdmin();
    const email = uniqueEmail();
    const res = await call('/api/admin/licences', {
      cookie: admin,
      body: {
        email,
        business_name: 'Cash Buyer',
        plan_id: 'year',
        note: 'paid by cheque 001234',
      },
    });
    expect(res.status).toBe(200);
    const audit = await call('/api/admin/audit', { cookie: admin });
    expect(
      audit.data.audit.some(
        (a: any) =>
          a.action === 'licence.issue' && a.target === res.data.licence.id
      )
    ).toBe(true);
    const found = await call(
      `/api/admin/licences?q=${encodeURIComponent(email)}`,
      { cookie: admin }
    );
    expect(found.data.licences).toHaveLength(1);
  });

  it('escapes wildcards in search', async () => {
    const admin = await signInAdmin();
    const res = await call('/api/admin/licences?q=%25', { cookie: admin });
    expect(res.status).toBe(200);
    expect(
      res.data.licences.every(
        (l: any) => l.email.includes('%') || l.business_name.includes('%')
      )
    ).toBe(true);
  });

  describe('resending a key', () => {
    afterEach(() => vi.unstubAllGlobals());

    async function issued() {
      const admin = await signInAdmin();
      const email = uniqueEmail();
      const res = await call('/api/admin/licences', {
        cookie: admin,
        body: {
          email,
          business_name: 'Resend Buyer',
          plan_id: 'year',
          note: 'first email bounced',
          send_email: false,
        },
      });
      return { admin, email, licence: res.data.licence };
    }

    it('shows the key in the list and emails it again', async () => {
      const { admin, email, licence } = await issued();
      const found = await call(
        `/api/admin/licences?q=${encodeURIComponent(email)}`,
        { cookie: admin }
      );
      expect(found.data.licences[0].key).toBe(licence.key);

      const sent: any[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
          sent.push({ url, body: JSON.parse(String(init.body)) });
          return new Response('{}', { status: 200 });
        })
      );
      const res = await call(`/api/admin/licences/${licence.id}/resend`, {
        cookie: admin,
        body: {},
        env: {
          RESEND_API_KEY: 're_test',
          MAIL_FROM: 'Ledra <keys@example.com>',
        },
      });
      expect(res.status).toBe(200);
      expect(res.data.email).toBe(email);
      expect(sent).toHaveLength(1);
      expect(sent[0].body.to).toBe(email);
      expect(sent[0].body.text).toContain(licence.key);
    });

    it('says so when email is not set up', async () => {
      const { admin, licence } = await issued();
      const res = await call(`/api/admin/licences/${licence.id}/resend`, {
        cookie: admin,
        body: {},
      });
      expect(res.status).toBe(502);
    });

    it('refuses withdrawn keys and non-admins', async () => {
      const { admin, email, licence } = await issued();
      await call(`/api/admin/licences/${licence.id}/revoke`, {
        cookie: admin,
        body: { reason: 'refunded' },
      });
      const gone = await call(`/api/admin/licences/${licence.id}/resend`, {
        cookie: admin,
        body: {},
      });
      expect(gone.status).toBe(404);
      const user = await signIn(email);
      const denied = await call(`/api/admin/licences/${licence.id}/resend`, {
        cookie: user,
        body: {},
      });
      expect(denied.status).toBe(403);
    });
  });
});
