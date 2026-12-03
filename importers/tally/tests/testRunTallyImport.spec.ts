import type DatabaseCore from 'backend/database/core';
import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import { readFileSync } from 'fs';
import path from 'path';
import test from 'tape';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';
import { parseTallyMasters } from '../masters';
import { runTallyImport } from '../runTallyImport';
import { parseTallyVouchers } from '../vouchers';
import { decodeTallyBuffer, parseXml } from '../xml';

function fixture(name: string) {
  return parseXml(
    decodeTallyBuffer(readFileSync(path.join(__dirname, 'fixtures', name)))
  );
}

const dayBook = fixture('vouchers.xml');
const masters = parseTallyMasters(fixture('masters.xml'));
masters.ledgers.push(...parseTallyMasters(dayBook).ledgers);
const vouchers = parseTallyVouchers(dayBook);
const options = { toDate: '2024-04-30', user: 'tally-import@example.com' };

let manager: DatabaseManager;
class TestDatabaseManager extends DatabaseManager {
  constructor() {
    super();
    manager = this;
  }
}

const fyo = new Fyo({
  DatabaseDemux: TestDatabaseManager,
  isTest: true,
  isElectron: false,
});

async function snapshot(db: DatabaseCore) {
  const knex = db.knex!;
  const tables = (await knex('sqlite_master')
    .where('type', 'table')
    .orderBy('name')
    .pluck('name')) as string[];
  return Promise.all(tables.map((table) => knex(table).orderBy('rowid')));
}

setupTestFyo(fyo, __filename);

test('Tally preview forecasts native and fallback postings without persisting changes', async (t) => {
  await fyo.singles.AccountingSettings!.setAndSync(
    'enablePartialPayment',
    true
  );
  const db = manager.db!;
  const before = await snapshot(db);

  const result = await runTallyImport(db, masters, vouchers, {
    ...options,
    preview: true,
  });

  t.ok(result.masters.counts.Account.created > 0);
  t.equal(result.vouchers.created, 9);
  t.equal(
    result.vouchers.documents.find(({ number }) => number === 'REC-1')?.doctype,
    'Payment'
  );
  t.deepEqual(
    result.reconciliation.fallbacks.map(({ number }) => number),
    ['SAL-R']
  );
  t.equal(result.reconciliation.ok, true);
  t.deepEqual(
    await snapshot(db),
    before,
    'all rows are restored after preview'
  );
  t.end();
});

test('an unknown voucher ledger rolls back the combined Tally import', async (t) => {
  const db = manager.db!;
  const before = await snapshot(db);
  const journal = vouchers.find(({ number }) => number === 'JRN-1')!;
  const bad = {
    ...journal,
    guid: 'rollback-bad',
    number: 'RB-2',
    ledgerEntries: journal.ledgerEntries.map((line, i) =>
      i ? { ...line, ledgerName: 'Unknown Ledger' } : line
    ),
  };

  try {
    await runTallyImport(db, masters, [journal, bad], {
      ...options,
      preview: false,
    });
    t.fail('expected an unknown ledger error');
  } catch (error) {
    t.match(String(error), /Unknown Ledger/i);
  }
  t.deepEqual(
    await snapshot(db),
    before,
    'all rows are restored after failure'
  );
  t.end();
});

test('a combined Tally import commits once and reuses voucher GUIDs on replay', async (t) => {
  const db = manager.db!;
  const result = await runTallyImport(db, masters, vouchers, {
    ...options,
    preview: false,
  });

  t.equal(result.vouchers.created, 9);
  t.equal(result.reconciliation.ok, true);
  t.equal(
    (await db.knex!('Account').where('name', 'City Bank').first())?.createdBy,
    options.user
  );
  const before = await snapshot(db);
  const replay = await runTallyImport(db, masters, vouchers, {
    ...options,
    preview: false,
  });

  t.equal(replay.masters.counts.Account.created, 0);
  t.equal(replay.vouchers.created, 0);
  t.equal(replay.vouchers.skippedExisting, 9);
  t.equal(replay.reconciliation.ok, true);
  t.deepEqual(await snapshot(db), before, 'replay leaves existing rows intact');
  t.end();
});

closeTestFyo(fyo, __filename);
