import { describe, expect, it } from 'vitest';
import { hashKey, verifyCheckin } from '../../utils/licence';
import {
  buyAndPay,
  call,
  env,
  publicKey,
  signIn,
  signInAdmin,
  uniqueEmail,
} from './helpers';

let counter = 0;
const machineId = () => `m-seat-${String(++counter).padStart(12, '0')}`;

async function boughtKey() {
  const cookie = await signIn(uniqueEmail('seats'));
  await buyAndPay(cookie);
  const [licence] = (await call('/api/me/licences', { cookie })).data.licences;
  return { cookie, licence, keyHash: await hashKey(licence.key) };
}

async function checkIn(keyHash: string, licenceId: string, machine: string) {
  const nonce = `n-${machine}-${++counter}`;
  const res = await call('/api/app/checkin', {
    body: {
      key_hash: keyHash,
      machine,
      nonce,
      name: machine,
      version: '1.0.0',
    },
    origin: null,
  });
  const record = await verifyCheckin(
    res.data.token,
    { id: licenceId, machine, nonce },
    await publicKey()
  );
  expect(record).not.toBeNull();
  return record!;
}

describe('computer limit per key', () => {
  it('gives out three seats, then refuses with the counts', async () => {
    const { licence, keyHash } = await boughtKey();
    const [a, b, c, d] = [machineId(), machineId(), machineId(), machineId()];
    for (const m of [a, b, c]) {
      expect((await checkIn(keyHash, licence.id, m)).active).toBe(true);
    }
    const fourth = await checkIn(keyHash, licence.id, d);
    expect(fourth).toMatchObject({ active: false, max: 3, used: 3 });
    // A computer that has a seat keeps it on every check-in.
    expect((await checkIn(keyHash, licence.id, a)).active).toBe(true);
    expect((await checkIn(keyHash, licence.id, a)).used).toBe(3);
  });

  it('lets the owner remove a computer, a few times a month', async () => {
    const { cookie, licence, keyHash } = await boughtKey();
    const ms = Array.from({ length: 7 }, machineId);
    for (const m of ms.slice(0, 3)) await checkIn(keyHash, licence.id, m);

    let mine = (await call('/api/me/licences', { cookie })).data.licences[0];
    expect(mine.devices_active).toBe(3);
    expect(mine.removals_left).toBe(3);

    // Remove one, and the next computer gets in.
    for (let i = 0; i < 3; i++) {
      const res = await call('/api/me/devices/remove', {
        cookie,
        body: { licence_id: licence.id, machine: ms[i] },
      });
      expect(res.status).toBe(200);
      expect((await checkIn(keyHash, licence.id, ms[3 + i])).active).toBe(true);
    }
    mine = (await call('/api/me/licences', { cookie })).data.licences[0];
    expect(mine.removals_left).toBe(0);

    // The fourth removal this month is refused, so a key can't be rotated
    // around many people.
    const capped = await call('/api/me/devices/remove', {
      cookie,
      body: { licence_id: licence.id, machine: ms[3] },
    });
    expect(capped.status).toBe(429);
    expect((await checkIn(keyHash, licence.id, ms[6])).active).toBe(false);

    // A removed computer can't just check back in while the seats are full.
    expect((await checkIn(keyHash, licence.id, ms[0])).active).toBe(false);

    // Nobody else can remove computers from the key.
    const stranger = await signIn(uniqueEmail('stranger'));
    const denied = await call('/api/me/devices/remove', {
      cookie: stranger,
      body: { licence_id: licence.id, machine: ms[4] },
    });
    expect(denied.status).toBe(404);
  });

  it('frees a seat that has not checked in for a month', async () => {
    const { licence, keyHash } = await boughtKey();
    const ms = Array.from({ length: 4 }, machineId);
    for (const m of ms.slice(0, 3)) await checkIn(keyHash, licence.id, m);
    expect((await checkIn(keyHash, licence.id, ms[3])).active).toBe(false);
    await env.DB.prepare(
      'UPDATE devices SET last_seen = ? WHERE licence_id = ? AND machine = ?'
    )
      .bind(Date.now() - 31 * 86_400_000, licence.id, ms[0])
      .run();
    expect((await checkIn(keyHash, licence.id, ms[3])).active).toBe(true);
    // The idle one comes back only if a seat is free again.
    expect((await checkIn(keyHash, licence.id, ms[0])).active).toBe(false);
  });

  it('lets the admin raise the limit and remove computers without a cap', async () => {
    const { licence, keyHash } = await boughtKey();
    const admin = await signInAdmin();
    const ms = Array.from({ length: 5 }, machineId);
    for (const m of ms.slice(0, 3)) await checkIn(keyHash, licence.id, m);

    const bad = await call(`/api/admin/licences/${licence.id}/limit`, {
      cookie: admin,
      body: { max_devices: 0 },
    });
    expect(bad.status).toBe(400);
    const raised = await call(`/api/admin/licences/${licence.id}/limit`, {
      cookie: admin,
      body: { max_devices: 4 },
    });
    expect(raised.status).toBe(200);
    expect(await checkIn(keyHash, licence.id, ms[3])).toMatchObject({
      active: true,
      max: 4,
      used: 4,
    });

    for (const m of ms.slice(0, 4)) {
      const res = await call(
        `/api/admin/licences/${licence.id}/devices/remove`,
        {
          cookie: admin,
          body: { machine: m },
        }
      );
      expect(res.status).toBe(200);
    }
    const devices = (
      await call(`/api/admin/licences/${licence.id}/devices`, { cookie: admin })
    ).data.devices;
    expect(devices.every((d: any) => !d.active)).toBe(true);
    expect((await checkIn(keyHash, licence.id, ms[4])).active).toBe(true);

    const listed = (
      await call(`/api/admin/licences?q=${licence.id}`, { cookie: admin })
    ).data.licences[0];
    expect(listed.max_devices).toBe(4);
  });

  it('gives no seat to a withdrawn key', async () => {
    const { licence, keyHash } = await boughtKey();
    const admin = await signInAdmin();
    await call(`/api/admin/licences/${licence.id}/revoke`, {
      cookie: admin,
      body: { reason: 'refund' },
    });
    expect(await checkIn(keyHash, licence.id, machineId())).toMatchObject({
      revoked: true,
      active: false,
    });
  });

  it('shares the seats between a key and its renewal', async () => {
    const { cookie, licence, keyHash } = await boughtKey();
    const ms = Array.from({ length: 4 }, machineId);
    for (const m of ms.slice(0, 3)) await checkIn(keyHash, licence.id, m);
    await buyAndPay(cookie, { kind: 'renewal', renew_licence_id: licence.id });
    const list = (await call('/api/me/licences', { cookie })).data.licences;
    const renewal = list.find((l: any) => l.renews_id === licence.id);
    const renewalHash = await hashKey(renewal.key);

    // The same computers move to the new key without needing more seats.
    expect((await checkIn(renewalHash, renewal.id, ms[0])).active).toBe(true);
    // A fourth computer gets in with neither key.
    expect((await checkIn(renewalHash, renewal.id, ms[3])).active).toBe(false);
    expect((await checkIn(keyHash, licence.id, ms[3])).active).toBe(false);

    // Removing a computer frees it on both keys.
    const res = await call('/api/me/devices/remove', {
      cookie,
      body: { licence_id: renewal.id, machine: ms[0] },
    });
    expect(res.status).toBe(200);
    expect((await checkIn(keyHash, licence.id, ms[3])).active).toBe(true);
    expect((await checkIn(renewalHash, renewal.id, ms[0])).active).toBe(false);
  });
});
