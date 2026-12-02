import BetterSQLite3 from 'better-sqlite3';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import test from 'tape';
import { CompanyBackups, selectExpiredBackups } from '../backups';

test('backup retention keeps newest daily and close backups', (t) => {
  const daily = Array.from({ length: 17 }, (_, i) => ({
    name: `daily-${i}`,
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
    kind: 'daily' as const,
  }));
  const close = Array.from({ length: 12 }, (_, i) => ({
    name: `close-${i}`,
    date: new Date(Date.UTC(2026, 1, i + 1)).toISOString(),
    kind: 'close' as const,
  }));

  const expired = selectExpiredBackups([...daily, ...close]);
  t.equal(expired.length, 5, 'expires three daily and two close backups');
  t.deepEqual(
    expired.sort(),
    ['daily-0', 'daily-1', 'daily-2', 'close-0', 'close-1'].sort()
  );
  t.end();
});

test('an on-close backup today does not stop the daily backup', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-daily-'));
  try {
    const dbPath = path.join(dir, 'Acme.books.db');
    const db = BetterSQLite3(dbPath);
    db.exec('create table t (x integer)');
    db.close();

    const backups = new CompanyBackups(dbPath);
    await backups.create('close');
    await backups.dailyIfDue();
    const kinds = await Promise.all(
      (
        await backups.list()
      ).map((b) =>
        fs.readFile(path.join(backups.folder, b.name + '.kind'), 'utf8')
      )
    );
    t.deepEqual(kinds.sort(), ['close', 'daily'], 'daily made after close');

    await backups.dailyIfDue();
    t.equal((await backups.list()).length, 2, 'only one daily per day');
  } finally {
    await fs.remove(dir);
  }
});
