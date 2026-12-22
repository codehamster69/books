import { DatabaseManager } from 'backend/database/manager';
import fs from 'fs-extra';
import { LicenceManager } from 'main/licence';
import type { TrialStore } from 'main/trialStores';
import os from 'os';
import path from 'path';
import test from 'tape';
import {
  addDays,
  earliestTrialStart,
  getLicenceStatus,
  GRACE_DAYS,
  importPublicKey,
  LicencePayload,
  hashKey,
  readOnlyReason,
  SEAT_DAYS,
  signCheckin,
  signLicence,
  signTrial,
  TRIAL_DAYS,
  verifyLicence,
  verifyTrial,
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

test('a licence.json that cannot be written does not turn licensing off', async (t) => {
  const { publicKey } = await keyPair();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-licence-'));
  // A folder in the file's place fails every write, on any OS and as root.
  await fs.ensureDir(path.join(root, 'licence.json'));
  const manager = new LicenceManager({
    folder: root,
    publicKey,
    now: () => new Date('2027-02-01T00:00:00Z'),
    trialStores: [memoryStore('other', '2026-12-01T00:00:00.000Z')],
  });
  await manager.load();
  t.equal(manager.status().state, 'trialEnded', 'loads and still checks');
  t.match(manager.writeDenial() ?? '', /read-only/);
  await fs.remove(root);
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

  for (const [method, ...args] of [
    ['postLedgerEntries', 'JournalEntry', 'JV-1', []],
    ['updateVoucherState', 'SalesInvoice', 'SINV-1', {}],
  ] as const) {
    try {
      await manager.callBespoke(method, ...args);
      t.fail(`${method} should be refused`);
    } catch (error) {
      t.match((error as Error).message, /trial has ended/, method);
    }
  }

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

function memoryStore(name: string, value?: string) {
  const store: TrialStore & { value?: string; broken?: boolean } = {
    name,
    value,
    read() {
      if (store.broken) {
        return Promise.reject(new Error('no keychain'));
      }
      return Promise.resolve(store.value);
    },
    write(startedAt) {
      if (store.broken) {
        return Promise.reject(new Error('no keychain'));
      }
      store.value = startedAt;
      return Promise.resolve();
    },
  };
  return store;
}

test('earliest trial start ignores missing, garbage and future dates', (t) => {
  const now = new Date('2026-12-10T00:00:00Z');
  t.equal(
    earliestTrialStart(
      [undefined, 'junk', '2026-12-05T00:00:00Z', '2026-12-01T00:00:00Z'],
      now
    ),
    '2026-12-01T00:00:00.000Z'
  );
  t.equal(
    earliestTrialStart(['2027-06-01T00:00:00Z'], now),
    undefined,
    'a date in the future is not believed'
  );
  t.end();
});

test('deleting licence.json does not restart the trial', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-trial-'));
  const { publicKey } = await keyPair();
  const keychain = memoryStore('keychain');
  const homeFile = memoryStore('home');
  let now = new Date('2026-12-01T00:00:00Z');
  const make = (stores: TrialStore[]) =>
    new LicenceManager({
      folder,
      publicKey,
      now: () => now,
      trialStores: stores,
    });

  await make([keychain, homeFile]).load();
  t.equal(keychain.value, '2026-12-01T00:00:00.000Z', 'keychain remembers');
  t.equal(homeFile.value, '2026-12-01T00:00:00.000Z', 'home file remembers');

  now = new Date('2027-01-15T00:00:00Z');
  await fs.remove(path.join(folder, 'licence.json'));
  let manager = make([keychain, homeFile]);
  await manager.load();
  t.equal(manager.status().state, 'trialEnded', 'app data wiped: still ended');

  homeFile.value = undefined;
  await fs.remove(path.join(folder, 'licence.json'));
  manager = make([keychain, homeFile]);
  await manager.load();
  t.equal(manager.status().state, 'trialEnded', 'only the keychain left');
  t.equal(homeFile.value, '2026-12-01T00:00:00.000Z', 'cleared store restored');

  keychain.value = '2027-01-14T00:00:00Z';
  manager = make([keychain, homeFile]);
  await manager.load();
  t.equal(
    manager.status().state,
    'trialEnded',
    'editing one store is not enough'
  );

  const broken = memoryStore('keychain');
  broken.broken = true;
  manager = make([broken]);
  await manager.load();
  t.equal(manager.status().state, 'trialEnded', 'a failing store is skipped');
  await fs.remove(folder);
});

test('online trial record: earliest wins, forged or foreign ones ignored', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-trial-'));
  const { privateKey, publicKey } = await keyPair();
  const pub = await importPublicKey(publicKey);
  const machine = 'm_abcdefghijklmnop';
  const now = new Date('2026-12-20T00:00:00Z');

  const token = await signTrial(
    { v: 1, machine, started: '2026-10-01T00:00:00.000Z' },
    privateKey
  );
  t.equal(
    await verifyTrial(token, machine, pub),
    '2026-10-01T00:00:00.000Z',
    'genuine record'
  );
  t.equal(
    await verifyTrial(token, 'm_someotherpc12345', pub),
    null,
    'record for another machine'
  );
  const other = await keyPair();
  t.equal(
    await verifyTrial(
      await signTrial(
        { v: 1, machine, started: '2026-01-01' },
        other.privateKey
      ),
      machine,
      pub
    ),
    null,
    'record not signed by the server'
  );

  const make = (fetchTrialToken: () => Promise<string | undefined>) =>
    new LicenceManager({
      folder,
      publicKey,
      now: () => now,
      machineId: machine,
      fetchTrialToken,
    });

  let manager = make(() => Promise.resolve(token));
  await manager.load();
  t.equal(manager.status().state, 'trial', 'new install looks like a trial');
  await manager.syncTrialOnline();
  t.equal(
    manager.status().state,
    'trialEnded',
    'server remembers an earlier trial on this machine'
  );

  await fs.remove(path.join(folder, 'licence.json'));
  manager = make(() => Promise.reject(new Error('offline')));
  await manager.load();
  await manager.syncTrialOnline();
  t.equal(manager.status().state, 'trial', 'offline: local records only');
  await fs.remove(folder);
});

test('online check-in: signed withdrawals apply, forged ones do not', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-checkin-'));
  const { privateKey, publicKey } = await keyPair();
  const machine = 'm_abcdefghijklmnop';
  const now = new Date('2026-12-20T00:00:00Z');
  const key = await signLicence(
    payload({ issued: '2026-12-01', expires: '2027-11-30' }),
    privateKey
  );
  let sent: { keyHash: string; machineId: string; nonce: string } | undefined;
  let lastToken: string | undefined;
  const answer = async (
    revoked: boolean,
    signer = privateKey,
    id = 'pay_TEST123'
  ) =>
    (lastToken = await signCheckin(
      {
        v: 1,
        id,
        machine,
        nonce: sent!.nonce,
        revoked,
        active: !revoked,
        max: 3,
        used: 1,
        at: now.toISOString(),
      },
      signer
    ));
  const make = (reply: () => Promise<string | undefined>) =>
    new LicenceManager({
      folder,
      publicKey,
      now: () => now,
      machineId: machine,
      checkIn: (info) => {
        sent = info;
        return reply();
      },
    });

  let manager = make(() => answer(false));
  await manager.load();
  await manager.activate(key);
  await manager.checkInOnline();
  t.equal(sent?.keyHash, await hashKey(key), 'sends only the key hash');
  t.equal(manager.status().state, 'active', 'not withdrawn');

  const other = await keyPair();
  manager = make(() => answer(true, other.privateKey));
  await manager.load();
  await manager.checkInOnline();
  t.equal(manager.status().state, 'active', 'forged withdrawal ignored');

  manager = make(() => answer(true, privateKey, 'pay_OTHER'));
  await manager.load();
  await manager.checkInOnline();
  t.equal(manager.status().state, 'active', 'answer about another key ignored');

  manager = make(() => answer(false));
  await manager.load();
  await manager.checkInOnline();
  const oldNotRevoked = lastToken;

  manager = make(() => answer(true));
  await manager.load();
  await manager.checkInOnline();
  // A withdrawn key counts for nothing: back to the trial (or read-only).
  t.equal(
    manager.status().keyError,
    'This licence key has been withdrawn.',
    'genuine withdrawal applies'
  );

  manager = make(() => Promise.reject(new Error('offline')));
  await manager.load();
  await manager.checkInOnline();
  t.equal(
    manager.status().keyError,
    'This licence key has been withdrawn.',
    'withdrawal remembered offline'
  );

  manager = make(() => Promise.resolve(oldNotRevoked));
  await manager.load();
  await manager.checkInOnline();
  t.equal(
    manager.status().keyError,
    'This licence key has been withdrawn.',
    'an old recorded answer cannot undo a withdrawal'
  );

  manager = make(() => answer(false));
  await manager.load();
  await manager.checkInOnline();
  t.equal(manager.status().state, 'active', 'reinstated key works again');
  await fs.remove(folder);
});

async function errorOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

test('seats: activation needs the server, a free seat and this computer', async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-seat-'));
  const { privateKey, publicKey } = await keyPair();
  const machine = 'm_abcdefghijklmnop';
  let now = new Date('2026-12-20T00:00:00Z');
  const key = await signLicence(
    payload({ issued: '2026-12-01', expires: '2027-11-30' }),
    privateKey
  );
  let seatFree = true;
  let online = true;
  const make = (machineId = machine) =>
    new LicenceManager({
      folder,
      publicKey,
      now: () => now,
      machineId,
      checkIn: async (info) => {
        if (!online) throw new Error('offline');
        return signCheckin(
          {
            v: 1,
            id: 'pay_TEST123',
            machine: info.machineId,
            nonce: info.nonce,
            revoked: false,
            active: seatFree,
            max: 3,
            used: 3,
            at: now.toISOString(),
          },
          privateKey
        );
      },
    });

  let manager = make();
  await manager.load();
  online = false;
  t.match(
    await errorOf(manager.activate(key)),
    /could not reach the licence server/,
    'offline activation is refused'
  );
  online = true;
  seatFree = false;
  t.match(
    await errorOf(manager.activate(key)),
    /already in use on 3 computers/,
    'no free seat: refused with the reason'
  );
  t.notEqual(manager.status().state, 'active', 'still not licensed');

  seatFree = true;
  await manager.activate(key);
  t.equal(manager.status().state, 'active', 'free seat: active');

  manager = make();
  await manager.load();
  t.equal(manager.status().state, 'active', 'seat survives a restart offline');

  // licence.json copied to another computer: the seat is not for it.
  manager = make('m_someothercomputer1');
  await manager.load();
  t.match(
    manager.status().keyError ?? '',
    /confirm this licence key online/,
    'a copied licence file does not license another computer'
  );

  // Offline for longer than SEAT_DAYS.
  online = false;
  now = new Date(now.getTime() + (SEAT_DAYS + 1) * 86_400_000);
  manager = make();
  await manager.load();
  await manager.checkInOnline();
  t.match(
    manager.status().keyError ?? '',
    /for 30 days/,
    'a seat runs out after a month offline'
  );

  // Turning the clock back does not bring it back.
  const later = now;
  now = new Date('2026-12-21T00:00:00Z');
  manager = make();
  await manager.load();
  t.notEqual(manager.status().state, 'active', 'clock turned back: still out');
  now = later;

  // Back online: the check-in renews the seat.
  online = true;
  await manager.checkInOnline();
  t.equal(manager.status().state, 'active', 'reconnecting renews the seat');

  // The owner removed this computer and gave the seat to another one.
  seatFree = false;
  await manager.checkInOnline();
  t.match(
    manager.status().keyError ?? '',
    /already in use on 3 computers/,
    'a removed computer loses its seat at the next check-in'
  );
  t.match(
    manager.writeDenial() ?? '',
    /already in use/,
    'and says why when a change is refused'
  );
  await fs.remove(folder);
});
