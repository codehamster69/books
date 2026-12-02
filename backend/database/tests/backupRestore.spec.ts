import BetterSQLite3 from 'better-sqlite3';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import test from 'tape';
import { unitsFromDecimal } from 'utils/exactMoney';
import { CompanyBackups } from '../backups';
import { DatabaseManager } from '../manager';

function trialBalance(file: string) {
  const db = BetterSQLite3(file, { readonly: true });
  try {
    const rows = db
      .prepare('SELECT account, debit, credit FROM AccountingLedgerEntry')
      .all() as { account: string; debit: string; credit: string }[];
    const balances = new Map<string, bigint>();
    for (const { account, debit, credit } of rows) {
      balances.set(
        account,
        (balances.get(account) ?? 0n) +
          unitsFromDecimal(debit) -
          unitsFromDecimal(credit)
      );
    }
    return [...balances].sort(([a], [b]) => a.localeCompare(b));
  } finally {
    db.close();
  }
}

test('online snapshot preserves the trial balance and restore saves current data', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-backup-'));
  const file = path.join(root, 'Test.books.db');
  const manager = new DatabaseManager();
  try {
    await manager._connect(file, 'in');
    const knex = manager.db!.knex!;
    await knex.raw('PRAGMA journal_mode = WAL');
    await knex.schema.createTable('AccountingLedgerEntry', (table) => {
      table.text('account');
      table.text('debit');
      table.text('credit');
    });
    await knex('AccountingLedgerEntry').insert([
      { account: 'Cash', debit: '100.01', credit: '0' },
      { account: 'Equity', debit: '0', credit: '100.01' },
    ]);

    const before = trialBalance(file);
    await manager.backUpNow();
    const [snapshot] = await manager.listBackups();
    t.deepEqual(
      trialBalance(path.join(root, 'backups', snapshot.name)),
      before,
      'snapshot opens and has the original trial balance'
    );

    await knex('AccountingLedgerEntry').insert([
      { account: 'Cash', debit: '0.09', credit: '0' },
      { account: 'Equity', debit: '0', credit: '0.09' },
    ]);
    const changed = trialBalance(file);
    t.notDeepEqual(changed, before, 'current balance changed after snapshot');

    await manager.restoreBackup(snapshot.name);
    t.deepEqual(
      trialBalance(file),
      before,
      'restore replaces the company data'
    );
    const safety = (await fs.readdir(path.join(root, 'backups'))).find(
      (name) => name.endsWith('.books.db') && name !== snapshot.name
    );
    t.ok(safety, 'restore keeps a safety snapshot');
    if (safety) {
      t.deepEqual(
        trialBalance(path.join(root, 'backups', safety)),
        changed,
        'safety snapshot contains the pre-restore balance'
      );
    }
  } finally {
    await manager.call('close');
    await fs.remove(root);
  }
});

test('daily snapshot skips a recent backup and closing records its own snapshot', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-backup-'));
  const file = path.join(root, 'Schedule.books.db');
  const manager = new DatabaseManager();
  manager.canBackUpAutomatically = async () => true;
  const backups = new CompanyBackups(file);
  try {
    await manager._connect(file, 'in');
    await manager.db!.knex!.raw('CREATE TABLE sample (name TEXT)');
    await backups.dailyIfDue();
    await backups.dailyIfDue();
    const daily = await backups.list();
    t.equal(daily.length, 1, 'only one daily snapshot is taken');
    t.equal(
      await fs.readFile(
        path.join(backups.folder, daily[0].name + '.kind'),
        'utf8'
      ),
      'daily',
      'daily snapshot is tracked for retention'
    );
    await manager.call('close');
    const snapshots = await backups.list();
    t.equal(snapshots.length, 2, 'closing creates a second snapshot');
    t.equal(
      await fs.readFile(
        path.join(backups.folder, snapshots[0].name + '.kind'),
        'utf8'
      ),
      'close',
      'on-close snapshot is tracked separately'
    );
  } finally {
    await manager.call('close');
    await fs.remove(root);
  }
});
