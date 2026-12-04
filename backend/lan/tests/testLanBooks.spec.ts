/**
 * Two "computers" keep books on one host company over the LAN: real
 * documents, number series and ledger posting, going through the encrypted
 * protocol exactly as the app's main process sends them.
 */
import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { ModelNameEnum } from 'models/types';
import { initializeInstance } from 'src/utils/initialization';
import test from 'tape';
import { getTestSetupWizardOptions } from 'tests/helpers';
import setupInstance from 'src/setup/setupInstance';
import { DatabaseDemuxBase, DatabaseMethod } from 'utils/db/types';
import { DatabaseManager } from '../../database/manager';
import { LanClient } from '../client';
import { newSharingCode } from '../protocol';
import { LanServer } from '../server';

const code = newSharingCode();
const hostManager = new DatabaseManager();
let server: LanServer;
let port = 0;

// The host's window uses the very manager the server shares.
const HostDemux = function () {
  return hostManager;
} as unknown as typeof DatabaseManager;
const host = new Fyo({
  DatabaseDemux: HostDemux,
  AuthDemux: DummyAuthDemux,
  isTest: true,
  isElectron: false,
});

function remoteFyo(id: string) {
  const client = new LanClient({
    host: '127.0.0.1',
    port: 0,
    sharingCode: code,
    client: id,
    name: id,
  });
  let lan: LanClient = client;
  class RemoteDemux extends DatabaseDemuxBase {
    async getSchemaMap() {
      return (await lan.request('schema')) as never;
    }
    createNewDatabase(): Promise<string> {
      throw new Error('not on a remote');
    }
    async connectToDatabase() {
      lan = new LanClient({
        host: '127.0.0.1',
        port,
        sharingCode: code,
        client: id,
        name: id,
      });
      return (await lan.hello()).countryCode;
    }
    async call(method: DatabaseMethod, ...args: unknown[]) {
      return await lan.request('call', method, args);
    }
    async callBespoke(method: string, ...args: unknown[]) {
      return await lan.request('bespoke', method, args);
    }
    async callAuth(method: string, ...args: unknown[]) {
      return await lan.request('auth', method, args);
    }
  }
  return new Fyo({
    DatabaseDemux: RemoteDemux,
    AuthDemux: DummyAuthDemux,
    isTest: true,
    isElectron: false,
  });
}

const pc1 = remoteFyo('pc1');
const pc2 = remoteFyo('pc2');

async function open(fyo: Fyo, username: string, password: string) {
  await fyo.db.connectToDatabase('lan://test');
  await fyo.db.login(username, password);
  await initializeInstance('lan://test', false, 'in', fyo);
}

test('setup: host company shared with two computers', async (t) => {
  await setupInstance(':memory:', getTestSetupWizardOptions(), host);
  await hostManager.callAuth('addUser', {
    username: 'owner',
    password: 'owner-pass-1',
    role: 'Admin',
  });
  await hostManager.callAuth('addUser', {
    username: 'clerk1',
    password: 'clerk-pass-1',
    role: 'Accountant',
  });
  await hostManager.callAuth('addUser', {
    username: 'clerk2',
    password: 'clerk-pass-2',
    role: 'Accountant',
  });
  // Masters made on the host.
  await host.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Buyer', role: 'Customer' })
    .sync();
  await host.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Pen', rate: 100 })
    .sync();

  server = new LanServer({
    manager: hostManager,
    sharingCode: code,
    port: 0,
    host: '127.0.0.1',
    changeWaitMs: 200,
  });
  port = await server.start();
  await open(pc1, 'clerk1', 'clerk-pass-1');
  await open(pc2, 'clerk2', 'clerk-pass-2');
  t.equal(
    pc1.singles.AccountingSettings?.companyName,
    'Test Company',
    'pc1 sees the host company'
  );
});

async function sell(fyo: Fyo, quantity: number) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Buyer',
    account: 'Debtors',
    date: '2026-04-15',
    items: [{ item: 'Pen', quantity, rate: 100 }],
  });
  await doc.sync();
  await doc.submit();
  return doc;
}

test('both computers bill at once without clashing numbers', async (t) => {
  const docs = await Promise.all([
    sell(pc1, 1),
    sell(pc2, 2),
    sell(pc1, 3),
    sell(pc2, 4),
  ]);
  const names = docs.map((doc) => doc.name);
  t.equal(
    new Set(names).size,
    4,
    `four different numbers: ${names.join(', ')}`
  );

  const rows = (await host.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields: ['name', 'submitted', 'grandTotal'],
  })) as { name: string; submitted: number }[];
  t.equal(rows.length, 4, 'all four on the host');
  t.ok(
    rows.every((row) => row.submitted),
    'all submitted'
  );

  const ledger = (await host.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['referenceName'],
    filters: { account: 'Debtors' },
  })) as { referenceName: string }[];
  t.equal(ledger.length, 4, 'each posted to Debtors once');

  const audit = (await hostManager.db!.knex!('AuditLog')
    .select('user', 'docName')
    .where({ schemaName: 'SalesInvoice', action: 'insert' })) as {
    user: string;
    docName: string;
  }[];
  t.deepEqual(
    [...new Set(audit.map((row) => row.user))].sort(),
    ['clerk1', 'clerk2'],
    'audit log names who billed'
  );
});

test('a stale copy cannot overwrite a newer one', async (t) => {
  const name = (
    (await host.db.getAllRaw(ModelNameEnum.Party, {
      fields: ['name'],
      filters: { name: 'Buyer' },
    })) as { name: string }[]
  )[0].name;
  const fresh = { skipDocumentCache: true };
  const onPc1 = await pc1.doc.getDoc(ModelNameEnum.Party, name, fresh);
  const onPc2 = await pc2.doc.getDoc(ModelNameEnum.Party, name, fresh);
  await onPc1.setAndSync('email', 'one@example.com');
  await onPc2.set('email', 'two@example.com');
  try {
    await onPc2.sync();
    t.fail('stale save went through');
  } catch (error) {
    t.match(
      String((error as Error).message),
      /modified after loading/,
      'pc2 is told to reload'
    );
  }
  const stored = (await hostManager.db!.knex!('Party')
    .where({ name })
    .first()) as { email: string };
  t.equal(stored.email, 'one@example.com', 'pc1’s change kept');
});

test('teardown', async (t) => {
  await server.stop();
  await host.close();
  t.pass('closed');
});
