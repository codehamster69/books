import { DatabaseManager } from 'backend/database/manager';
import fs from 'fs-extra';
import { LicenceManager } from 'main/licence';
import os from 'os';
import path from 'path';
import test from 'tape';
import {
  addDays,
  getLicenceStatus,
  GRACE_DAYS,
  importPublicKey,
  LicencePayload,
  readOnlyReason,
  signLicence,
  TRIAL_DAYS,
  verifyLicence,
} from '../index';

async function keyPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey)
  );
  const publicKey = Buffer.from(raw).toString('base64url');
  return { privateKey: pair.privateKey, publicKey };
}

const payload = (values: Partial<LicencePayload> = {}): LicencePayload => ({
  v: 1,
  id: 'pay_TEST123',
  name: 'Sharma Traders',
  email: 'accounts@example.com',
  plan: 'Standard (1 year)',
  issued: '2026-12-01',
  expires: '2027-11-30',
  ...values,
});

async function rejects(t: test.Test, promise: Promise<unknown>, msg: string) {
  try {
    await promise;
    t.fail(`${msg}: did not throw`);
  } catch (error) {
    t.match((error as Error).message, /not valid|withdrawn/, msg);
  }
}

test('a signed key verifies and round-trips its payload', async (t) => {
  const { privateKey, publicKey } = await keyPair();
  const key = await signLicence(
    payload({ name: 'शर्मा ट्रेडर्स' }),
    privateKey
  );
  t.match(key, /^LEDRA1\.[\w-]+\.[\w-]+$/, 'key format');
  const verified = await verifyLicence(key, await importPublicKey(publicKey));
  t.equal(verified.name, 'शर्मा ट्रेडर्स', 'unicode name survives');
  t.equal(verified.expires, '2027-11-30');

  const wrapped = key.replace(/(.{60})/g, '$1\n  ');
  t.equal(
    (await verifyLicence(wrapped, await importPublicKey(publicKey))).id,
    'pay_TEST123',
    'line breaks from email clients are ignored'
  );
});

test('forged, edited and foreign keys are refused', async (t) => {
  const { privateKey, publicKey } = await keyPair();
  const other = await keyPair();
  const pub = await importPublicKey(publicKey);
  const key = await signLicence(payload(), privateKey);
  const [prefix, body, sig] = key.split('.');

  const edited = Buffer.from(
    JSON.stringify({ ...payload(), expires: null })
  ).toString('base64url');
  await rejects(t, verifyLicence(`${prefix}.${edited}.${sig}`, pub), 'edited');
  await rejects(
    t,
    verifyLicence(await signLicence(payload(), other.privateKey), pub),
    'signed by another key'
  );
  await rejects(t, verifyLicence(`${prefix}.${body}`, pub), 'no signature');
  await rejects(t, verifyLicence('hello', pub), 'garbage');
  await rejects(t, verifyLicence(`LEDRA2.${body}.${sig}`, pub), 'prefix');
});

test('status: trial, active, grace, expired, perpetual, revoked', (t) => {
  const at = (iso: string) => new Date(iso);
  const trialStartedAt = '2026-12-01T10:00:00Z';

  let s = getLicenceStatus({ now: at('2026-12-05T10:00:00Z'), trialStartedAt });
  t.deepEqual([s.state, s.writable, s.daysLeft], ['trial', true, 26], 'trial');

  s = getLicenceStatus({
    now: at(addDays('2026-12-01', TRIAL_DAYS) + 'T10:00:01Z'),
    trialStartedAt,
  });
  t.deepEqual([s.state, s.writable], ['trialEnded', false], 'trial ended');
  t.match(readOnlyReason(s), /trial has ended.*export/, 'read-only reason');

  const licence = payload();
  s = getLicenceStatus({
    now: at('2027-11-30T23:00:00Z'),
    trialStartedAt,
    licence,
  });
  t.deepEqual([s.state, s.writable], ['active', true], 'expiry day is usable');

  s = getLicenceStatus({
    now: at('2027-12-01T00:00:00Z'),
    trialStartedAt,
    licence,
  });
  t.deepEqual(
    [s.state, s.writable, s.daysLeft],
    ['grace', true, GRACE_DAYS],
    'grace starts the next day'
  );

  s = getLicenceStatus({
    now: at(addDays('2027-12-01', GRACE_DAYS) + 'T00:00:00Z'),
    trialStartedAt,
    licence,
  });
  t.deepEqual([s.state, s.writable], ['expired', false], 'expired after grace');
  t.match(readOnlyReason(s), /expired on 2027-11-30/);

  s = getLicenceStatus({
    now: at('2040-01-01T00:00:00Z'),
    trialStartedAt,
    licence: payload({ expires: null }),
  });
  t.deepEqual([s.state, s.writable], ['active', true], 'perpetual key');

  s = getLicenceStatus({
    now: at('2026-12-02T00:00:00Z'),
    trialStartedAt,
    licence,
    revokedIds: ['pay_TEST123'],
  });
  t.equal(s.state, 'trial', 'revoked key falls back to the trial');
  t.match(s.keyError ?? '', /withdrawn/);
  t.end();
});

test('LicenceManager stores keys and starts the trial once', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-licence-'));
  const { privateKey, publicKey } = await keyPair();
  let now = new Date('2026-12-01T00:00:00Z');
  const make = () => new LicenceManager({ folder, publicKey, now: () => now });

  const off = new LicenceManager({ folder, publicKey: '' });
  await off.load();
  t.equal(off.status().state, 'unenforced', 'no public key: licensing off');
  t.equal(off.writeDenial(), null);

  let manager = make();
  await manager.load();
  t.equal(manager.status().state, 'trial', 'first run starts the trial');

  now = new Date('2027-02-01T00:00:00Z');
  manager = make();
  await manager.load();
  t.equal(manager.status().state, 'trialEnded', 'trial start is remembered');
  t.match(manager.writeDenial() ?? '', /read-only/);

  await rejects(t, manager.activate('LEDRA1.bad.key'), 'bad key refused');
  t.equal(manager.status().state, 'trialEnded', 'bad key changes nothing');

  const key = await signLicence(
    payload({ issued: '2027-02-01', expires: '2028-01-31' }),
    privateKey
  );
  t.equal((await manager.activate(key)).state, 'active', 'activated');

  manager = make();
  await manager.load();
  t.equal(manager.status().state, 'active', 'key survives a restart');
  t.equal(manager.status().licence?.name, 'Sharma Traders');

  now = new Date('2028-03-01T00:00:00Z');
  t.equal(manager.status().state, 'expired', 'expiry applies without restart');

  t.equal((await manager.remove()).state, 'trialEnded', 'key removed');
  await fs.remove(folder);
});

test('without a licence, writes are refused but reads still work', async (t) => {
  const manager = new DatabaseManager();
  await manager.createNewDatabase(':memory:', 'in');
  const now = new Date().toISOString();
  const meta = { created: now, modified: now, createdBy: 'a', modifiedBy: 'a' };
  t.teardown(async () => {
    await manager.call('close');
  });
  await manager.call('insert', 'Party', {
    ...meta,
    name: 'Buyer',
    role: 'Customer',
  });

  let denial: string | null = 'Your free trial has ended. Books are read-only.';
  manager.licenceWriteDenial = () => denial;

  try {
    await manager.call('insert', 'Party', {
      ...meta,
      name: 'Seller',
      role: 'Supplier',
    });
    t.fail('insert should be refused');
  } catch (error) {
    t.equal((error as Error).name, 'ForbiddenError');
    t.match((error as Error).message, /trial has ended/);
  }

  try {
    await manager.call('update', 'Party', {
      name: 'Buyer',
      role: 'Both',
      modified: now,
    });
    t.fail('update should be refused');
  } catch (error) {
    t.match((error as Error).message, /trial has ended/, 'update refused');
  }

  const parties = (await manager.call('getAll', 'Party', {
    fields: ['name'],
  })) as { name: string }[];
  t.deepEqual(
    parties.map((p) => p.name),
    ['Buyer'],
    'reads still work'
  );

  await manager.call('insert', 'Misc', { openCount: 3 });
  t.pass("the app's own bookkeeping writes still work");

  denial = null;
  await manager.call('insert', 'Party', {
    ...meta,
    name: 'Seller',
    role: 'Supplier',
  });
  t.pass('writes resume once licensed');
});
