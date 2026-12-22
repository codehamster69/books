import fs from 'fs-extra';
import { createServer } from 'http';
import os from 'os';
import path from 'path';
import test from 'tape';
import { DatabaseManager } from '../../database/manager';
import { LanClient } from '../client';
import {
  decode,
  deriveLanKey,
  encode,
  isValidSharingCode,
  newNonce,
  newSharingCode,
  seal,
  unseal,
} from '../protocol';
import { LanServer } from '../server';

const code = newSharingCode();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledra-lan-'));
const dbPath = path.join(dir, 'host.books.db');
const manager = new DatabaseManager();
let server: LanServer;
let port = 0;

const client = (id: string, sharingCode = code) =>
  new LanClient({
    host: '127.0.0.1',
    port,
    sharingCode,
    client: id,
    name: `PC ${id}`,
    timeoutMs: 10_000,
  });

function uom(name: string) {
  const now = new Date();
  return {
    name,
    isWhole: false,
    created: now,
    modified: now,
    createdBy: 'x',
    modifiedBy: 'x',
  };
}

async function rejects(
  t: test.Test,
  promise: Promise<unknown>,
  pattern: RegExp,
  message: string
) {
  try {
    await promise;
    t.fail(`${message}: did not throw`);
  } catch (error) {
    t.match(String((error as Error).message), pattern, message);
  }
}

test('setup: host company with users, sharing on', async (t) => {
  await manager.createNewDatabase(dbPath, 'in');
  await manager.callAuth('addUser', {
    username: 'admin',
    password: 'admin-pass-1',
    role: 'Admin',
  });
  await manager.callAuth('addUser', {
    username: 'clerk',
    password: 'clerk-pass-1',
    role: 'Viewer',
  });
  await manager.callAuth('addUser', {
    username: 'boss',
    password: 'boss-pass-1',
    role: 'Admin',
  });
  // The first Admin is signed in here; sign out so the window is clean.
  await manager.callAuth('logout');
  server = new LanServer({
    manager,
    sharingCode: code,
    port: 0,
    host: '127.0.0.1',
    changeWaitMs: 300,
  });
  port = await server.start();
  t.ok(port > 0, 'listening');
});

test('sharing code and wire format', (t) => {
  t.ok(isValidSharingCode(code), 'new code is valid');
  t.ok(isValidSharingCode(code.toLowerCase().replace(/-/g, ' ')), 'loose');
  t.notOk(isValidSharingCode('ABCD-EFGH'), 'too short');
  const value = {
    when: new Date('2026-04-01T00:00:00Z'),
    raw: Buffer.from('hi'),
  };
  const back = decode(encode(value)) as typeof value;
  t.ok(back.when instanceof Date, 'dates survive');
  t.equal(back.when.toISOString(), '2026-04-01T00:00:00.000Z');
  t.equal(Buffer.from(back.raw).toString(), 'hi', 'bytes survive');
  const args = decode(encode(['Item', undefined, null])) as unknown[];
  t.equal(args.length, 3, 'argument count kept');
  t.equal(args[1], undefined, 'undefined argument stays undefined');
  t.equal(args[2], null, 'null stays null');
  t.end();
});

test('wrong code, replay and stale requests are refused', async (t) => {
  await rejects(
    t,
    client('a', newSharingCode()).hello(),
    /sharing code is wrong/,
    'wrong code'
  );

  // Send the same sealed request twice.
  const key = deriveLanKey(code);
  const message = {
    client: 'raw',
    name: 'raw',
    ts: Date.now(),
    nonce: newNonce(),
    kind: 'hello',
  };
  const post = (body: unknown) =>
    new Promise<number>((resolve, reject) => {
      const text = JSON.stringify(body);
      const req = require('http').request(
        { host: '127.0.0.1', port, method: 'POST', path: '/rpc' },
        (res: import('http').IncomingMessage) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end(text);
    });
  const box = seal(key, message);
  t.equal(await post(box), 200, 'first request answered');
  t.equal(await post(box), 400, 'replayed request refused');
  t.equal(
    await post(seal(key, { ...message, nonce: newNonce(), ts: 0 })),
    400,
    'stale request refused'
  );
  t.equal(
    await post(seal(key, { ...message, nonce: newNonce(), client: 'local' })),
    400,
    'cannot pose as the host window'
  );
});

test('each computer signs in on its own', async (t) => {
  const a = client('a');
  const b = client('b');
  const hello = await a.hello();
  t.equal(hello.countryCode, 'in', 'hello gives the country');

  await rejects(
    t,
    a.request('call', 'getAll', ['UOM']),
    /Sign in/,
    'a must sign in'
  );
  await a.request('auth', 'login', ['admin', 'admin-pass-1']);
  await b.request('auth', 'login', ['clerk', 'clerk-pass-1']);

  const statusA = (await a.request('auth', 'status')) as {
    user: { username: string };
  };
  const statusB = (await b.request('auth', 'status')) as {
    user: { username: string };
  };
  t.equal(statusA.user.username, 'admin', 'a is admin');
  t.equal(statusB.user.username, 'clerk', 'b is clerk');
  const local = (await manager.callAuth('status')) as { user: unknown };
  t.equal(local.user, null, 'host window is not signed in by them');

  await a.request('call', 'insert', ['UOM', uom('Crate')]);
  t.ok(await manager.db!.exists('UOM', 'Crate'), 'admin wrote on the host');
  await rejects(
    t,
    b.request('call', 'insert', ['UOM', uom('Sack')]),
    /not allowed|Viewer|cannot|permission/i,
    'viewer cannot write'
  );

  const audit = (await manager.db!.knex!('AuditLog')
    .select('user')
    .where({ schemaName: 'UOM', docName: 'Crate' })) as { user: string }[];
  t.deepEqual(
    audit.map((row) => row.user),
    ['admin'],
    'audit log names the remote user'
  );

  t.deepEqual(
    server.clients.map((info) => info.name).sort(),
    ['PC a', 'PC b', 'raw'],
    'host sees the computers'
  );
  await b.close();
  const after = (await manager.callAuth('status')) as { user: unknown };
  t.equal(after.user, null, 'still nobody signed in here');
});

test('changes reach the other computers', async (t) => {
  const a = client('a');
  const c = client('c');
  await c.request('auth', 'login', ['admin', 'admin-pass-1']);

  const batches: { schemaName: string; name: string }[][] = [];
  const first = (await c.request('changes', undefined, [
    Number.MAX_SAFE_INTEGER,
  ])) as { seq: number };
  const seen = new Promise<void>((resolve) => {
    c.startPolling((batch) => {
      batches.push(batch.changes);
      resolve();
    });
  });
  // Let the first poll learn the current position.
  await new Promise((resolve) => setTimeout(resolve, 400));
  await a.request('call', 'insert', ['UOM', uom('Drum')]);
  await seen;
  c.stopPolling();
  t.ok(first.seq > 0, 'feed has a position');
  t.deepEqual(
    batches[0].map(({ schemaName, name }) => ({ schemaName, name })),
    [{ schemaName: 'UOM', name: 'Drum' }],
    "c hears about a's insert"
  );

  const own = (await a.request('changes', undefined, [first.seq])) as {
    changes: unknown[];
  };
  t.equal(own.changes.length, 0, 'a is not told about its own write');
});

test("interleaved writes keep each computer's user", async (t) => {
  const a = client('a');
  const d = client('d');
  await d.request('auth', 'login', ['boss', 'boss-pass-1']);
  const names = (prefix: string) =>
    Array.from({ length: 8 }, (_, i) => `${prefix}${i}`);
  await Promise.all([
    ...names('A').map((name) =>
      a.request('call', 'insert', ['UOM', uom(name)])
    ),
    ...names('D').map((name) =>
      d.request('call', 'insert', ['UOM', uom(name)])
    ),
  ]);
  const rows = (await manager.db!.knex!('AuditLog')
    .select('user', 'docName')
    .where({ schemaName: 'UOM' })
    .whereIn('docName', [...names('A'), ...names('D')])) as {
    user: string;
    docName: string;
  }[];
  t.equal(rows.length, 16, 'all written');
  t.ok(
    rows.every(
      (row) => row.user === (row.docName[0] === 'A' ? 'admin' : 'boss')
    ),
    "each row has its own computer's user"
  );
});

test('a computer without a licence can only read', async (t) => {
  const e = new LanClient({
    host: '127.0.0.1',
    port,
    sharingCode: code,
    client: 'e',
    name: 'PC e',
    licenceDenial: () => 'Ledra is not activated on this computer.',
  });
  await e.request('auth', 'login', ['admin', 'admin-pass-1']);
  await rejects(
    t,
    e.request('call', 'insert', ['UOM', uom('Tin')]),
    /not activated/,
    'write refused'
  );
  const rows = (await e.request('call', 'getAll', ['UOM'])) as unknown[];
  t.ok(rows.length > 0, 'reads work');
});

test('no reply names another computer', async (t) => {
  const a = client('a');
  await client('d').request('call', 'insert', ['UOM', uom('Bale')]);
  const feed = await a.request('changes', undefined, [1]);
  t.match(JSON.stringify(feed), /Bale/, 'the change is listed');
  // The id is what signs a computer in, so knowing it is being that user.
  t.doesNotMatch(JSON.stringify(feed), /"client"/, 'without who made it');
});

test('a Viewer cannot post to the ledger over the network', async (t) => {
  const viewer = client('viewer');
  await viewer.request('auth', 'login', ['clerk', 'clerk-pass-1']);
  for (const [method, ...args] of [
    ['postLedgerEntries', 'JournalEntry', 'JV-1', []],
    ['updateVoucherState', 'SalesInvoice', 'SINV-1', {}],
  ]) {
    await rejects(
      t,
      viewer.request('bespoke', method as string, args),
      /Viewer users cannot post/,
      method as string
    );
  }
});

test('a password reset or a removed user signs that person out', async (t) => {
  const admin = client('a');
  const viewer = client('viewer');
  await admin.request('auth', 'resetPassword', ['clerk', 'clerk-pass-2']);
  await rejects(
    t,
    viewer.request('call', 'getAll', ['UOM']),
    /Sign in/,
    'signed in with the old password'
  );
  await viewer.request('auth', 'login', ['clerk', 'clerk-pass-2']);

  const other = client('other');
  await other.request('auth', 'login', ['clerk', 'clerk-pass-2']);
  await other.request('auth', 'changePassword', [
    'clerk-pass-2',
    'clerk-pass-3',
  ]);
  await rejects(
    t,
    viewer.request('call', 'getAll', ['UOM']),
    /Sign in/,
    'changing your password signs out your other computers'
  );
  t.ok(await other.request('call', 'getAll', ['UOM']), 'but not this one');
});

test('role changes reach signed-in computers at once', async (t) => {
  const admin = client('a');
  const role = {
    name: 'Store',
    doctypes: ['Item'],
    canSubmit: false,
    reports: false,
  };
  await admin.request('auth', 'saveRole', [role]);
  await admin.request('auth', 'updateUser', ['clerk', { role: 'Store' }]);
  const other = client('other');
  const permissions = async () =>
    (
      (await other.request('auth', 'status')) as {
        user: { permissions?: { doctypes: string[] } };
      }
    ).user.permissions?.doctypes;
  t.deepEqual(await permissions(), ['Item'], 'new role');
  await admin.request('auth', 'saveRole', [{ ...role, doctypes: ['Party'] }]);
  t.deepEqual(await permissions(), ['Party'], 'changed role');
});

test('a shortened authentication tag is refused', (t) => {
  const key = deriveLanKey(code);
  const box = seal(key, { hello: 1 });
  t.deepEqual(unseal(key, box), { hello: 1 });
  const tag = Buffer.from(box.tag, 'base64').subarray(0, 4).toString('base64');
  t.throws(() => unseal(key, { ...box, tag }));
  t.end();
});

test('remote cannot close the host company', async (t) => {
  const a = client('a');
  await a.request('call', 'close');
  t.ok(manager.db?.knex, 'still open');
});

test('teardown', async (t) => {
  await server.stop();
  await manager.call('close');
  await fs.remove(dir);
  t.pass('closed');
});

// The tests need nothing else from http.
void createServer;
