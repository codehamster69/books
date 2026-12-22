import BetterSQLite3 from 'better-sqlite3';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import test from 'tape';
import { snapshotDatabase } from '../../database/backups';
import { BackupPasswordError, packBackup, unpackBackup } from '../archive';
import { FolderTarget } from '../folderTarget';
import {
  BackupTarget,
  LastCopy,
  listCopies,
  parseCopy,
  readCompany,
  restoreCopy,
  runOffsite,
  safeFileName,
  selectExpiredCopies,
  storeCopy,
} from '../offsite';

async function withFolder(run: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-offsite-test-'));
  try {
    await run(root);
  } finally {
    await fs.remove(root);
  }
}

function makeCompany(file: string, name = 'Asha Traders', id = 'abc123') {
  const db = BetterSQLite3(file);
  db.exec(`
    CREATE TABLE SingleValue (parent TEXT, fieldname TEXT, value TEXT);
    CREATE TABLE Entry (amount TEXT);
  `);
  const insert = db.prepare('INSERT INTO SingleValue VALUES (?, ?, ?)');
  insert.run('SystemSettings', 'instanceId', id);
  insert.run('AccountingSettings', 'companyName', name);
  const entry = db.prepare('INSERT INTO Entry VALUES (?)');
  for (let i = 0; i < 2000; i++) {
    entry.run(`${i}.05`);
  }
  db.close();
}

function addEntry(file: string) {
  const db = BetterSQLite3(file);
  db.prepare('INSERT INTO Entry VALUES (?)').run('1.00');
  db.close();
}

function countEntries(file: string) {
  const db = BetterSQLite3(file, { readonly: true });
  try {
    return (
      db.prepare('SELECT count(*) AS n FROM Entry').get() as { n: number }
    ).n;
  } finally {
    db.close();
  }
}

test('archive: round trip with and without a password', async (t) => {
  await withFolder(async (root) => {
    const file = path.join(root, 'a.db');
    const out = path.join(root, 'out.db');
    makeCompany(file);
    const original = await fs.readFile(file);

    for (const password of [undefined, 'किताब 123']) {
      const archive = path.join(root, `packed-${String(!!password)}`);
      await packBackup(file, archive, password);
      await unpackBackup(archive, out, password);
      t.ok((await fs.readFile(out)).equals(original), 'same bytes come back');
      t.ok(
        (await fs.stat(archive)).size < original.length,
        'archive is smaller'
      );
    }

    const locked = path.join(root, 'packed-true');
    for (const password of [undefined, 'wrong']) {
      await fs.remove(out);
      const error = await unpackBackup(locked, out, password).catch(
        (e: unknown) => e
      );
      t.ok(error instanceof BackupPasswordError, `refused: ${String(error)}`);
      t.notOk(await fs.pathExists(out), 'nothing half-read is left');
    }

    const damaged = await fs.readFile(locked);
    damaged[damaged.length >> 1] ^= 1;
    await fs.writeFile(locked, damaged);
    const error = await unpackBackup(locked, out, 'किताब 123').catch(
      (e: unknown) => e
    );
    t.ok(error instanceof Error, 'a changed byte is noticed');

    await unpackBackup(file, out);
    t.ok((await fs.readFile(out)).equals(original), 'takes a plain company');
  });
});

test('file names', (t) => {
  t.equal(safeFileName('A/B: "C" <1>.'), 'A B C 1');
  t.equal(safeFileName('..'), 'Company');
  t.equal(safeFileName('शर्मा एंड संस'), 'शर्मा एंड संस');
  const copy = parseCopy({
    id: '1',
    folder: 'f',
    size: 1,
    name: 'My_Shop_2026-12-22T10-15-30Z_0a1b2c.books.db.enc',
  });
  t.equal(copy?.company, 'My_Shop');
  t.equal(copy?.date, '2026-12-22T10:15:30Z');
  t.equal(copy?.encrypted, true);
  t.equal(
    parseCopy({ id: '1', folder: 'f', size: 1, name: 'notes.txt' }),
    null
  );
  t.end();
});

test('retention keeps 14 days and 12 months', (t) => {
  const copies: { date: string }[] = [];
  for (let day = 0; day < 500; day++) {
    for (const hour of [5, 15]) {
      const date = new Date(Date.UTC(2025, 0, 1 + day, hour)).toISOString();
      copies.push({ date });
    }
  }
  const expired = new Set(selectExpiredCopies(copies));
  const kept = copies.filter((copy) => !expired.has(copy));
  t.equal(kept.length, 14 + 11, 'this month is among the 14 days');
  t.ok(
    kept.every(({ date }) => date.includes('T15')),
    'newest of each day'
  );
  t.ok(kept.includes(copies.at(-1)!), 'the newest copy is kept');
  t.deepEqual(selectExpiredCopies(kept), [], 'nothing more to remove');
  t.end();
});

test('folder: store, skip unchanged, repair, restore', async (t) => {
  await withFolder(async (root) => {
    const dbPath = path.join(root, 'live.books.db');
    const drive = path.join(root, 'pendrive');
    await fs.ensureDir(drive);
    makeCompany(dbPath);

    const target = new FolderTarget(drive);
    let last: LastCopy | undefined;
    const run = async () => {
      const { folder: result } = await runOffsite({
        dbPath,
        computer: '0a1b2c',
        targets: { folder: target },
        lastCopy: () => last,
        snapshot: snapshotDatabase,
        workFolder: path.join(root, 'work'),
      });
      if ('error' in result) {
        throw result.error;
      }
      last = result;
      return result.name;
    };

    const first = await run();
    t.equal(await run(), first, 'unchanged books are not copied again');
    let copies = await listCopies(target);
    t.equal(copies.length, 1);
    t.equal(copies[0].folder, 'Asha Traders (abc123)');
    t.equal(copies[0].company, 'Asha Traders');
    t.deepEqual(await fs.readdir(path.join(root, 'work')), [], 'work is tidy');

    await target.remove(copies[0].id);
    await run();
    copies = await listCopies(target);
    t.equal(copies.length, 1, 'a deleted copy is made again');

    for (const inside of [
      path.join(drive, 'Ledra Backups'),
      path.dirname(copies[0].id),
    ]) {
      t.equal(
        (await listCopies(new FolderTarget(inside))).length,
        1,
        `found from ${path.basename(inside)}`
      );
    }

    addEntry(dbPath);
    const restored: string[] = [];
    for (let i = 0; i < 2; i++) {
      restored.push(
        await restoreCopy({
          fetch: (file) => target.download(copies[0].id, file),
          folder: path.join(root, 'new computer'),
        })
      );
    }
    t.deepEqual(
      restored.map((file) => path.basename(file)),
      ['Asha Traders.books.db', 'Asha Traders (2).books.db'],
      'an existing company is never replaced'
    );
    t.equal(countEntries(restored[0]), 2000);
    t.equal(countEntries(dbPath), 2001, 'live company is untouched');
    t.deepEqual(readCompany(restored[0]), {
      id: 'abc123',
      name: 'Asha Traders',
    });

    await fs.remove(drive);
    t.ok(
      await run().then(
        () => false,
        (error: Error) => /not available/.test(error.message)
      ),
      'an unplugged drive is an error'
    );
    t.notOk(await fs.pathExists(drive), 'and is not created');
  });
});

test('old copies go only after the new one, never another file’s', async (t) => {
  await withFolder(async (root) => {
    const snapshot = path.join(root, 'snapshot.db');
    makeCompany(snapshot);
    const target = new FolderTarget(root);
    const store = (origin: string, day: number, name = 'Asha Traders') =>
      storeCopy({
        target,
        snapshot,
        company: { id: 'abc123', name },
        origin,
        now: new Date(Date.UTC(2026, 10, day, 12)),
      });

    await store('bbbbbb', 1);
    for (let day = 1; day <= 18; day++) {
      await store('aaaaaa', day, day > 9 ? 'Asha & Sons' : undefined);
    }
    const copies = await listCopies(target);
    t.equal(copies.filter((c) => c.origin === 'aaaaaa').length, 14);
    t.equal(copies.filter((c) => c.origin === 'bbbbbb').length, 1);
    t.equal(
      new Set(copies.map(({ folder }) => folder)).size,
      1,
      'a renamed company keeps its folder'
    );

    const broken: BackupTarget = {
      list: () => target.list(),
      download: () => Promise.reject(new Error('unused')),
      upload: () => Promise.reject(new Error('disk full')),
      remove: () => {
        t.fail('nothing may be removed when storing failed');
        return Promise.resolve();
      },
    };
    const error = await storeCopy({
      target: broken,
      snapshot,
      company: { id: 'abc123', name: 'Asha Traders' },
      origin: 'aaaaaa',
    }).catch((e: Error) => e.message);
    t.equal(error, 'disk full');
  });
});

test('a copy restored next to the original never pushes out its backups', async (t) => {
  await withFolder(async (root) => {
    const target = new FolderTarget(path.join(root, 'place'));
    await fs.ensureDir(path.join(root, 'place'));
    const run = (dbPath: string) =>
      runOffsite({
        dbPath,
        computer: '0a1b2c',
        lastCopy: () => undefined,
        targets: { place: target },
        snapshot: snapshotDatabase,
        workFolder: path.join(root, 'work'),
      });

    const original = path.join(root, 'Asha Traders.books.db');
    const restored = path.join(root, 'Asha Traders (2).books.db');
    makeCompany(original);
    await fs.copy(original, restored);
    addEntry(original);
    const { place } = await run(original);
    await run(restored);

    const names = (await listCopies(target)).map(({ name }) => name);
    t.equal(names.length, 2, 'both files have a copy from today');
    t.ok('name' in place && names.includes(place.name));
  });
});

test('a damaged company is never copied, and never restored', async (t) => {
  await withFolder(async (root) => {
    const file = path.join(root, 'live.books.db');
    makeCompany(file);
    const bytes = await fs.readFile(file);
    bytes.fill(0xff, 4096 * 2, 4096 * 5);
    await fs.writeFile(file, bytes);

    const refused = (promise: Promise<unknown>) =>
      promise.then(
        () => '',
        (error: Error) => error.message
      );
    t.match(
      await refused(snapshotDatabase(file, path.join(root, 'copy.db'))),
      /damaged/
    );

    const archive = path.join(root, 'a.gz');
    await packBackup(file, archive);
    const folder = path.join(root, 'restored');
    t.match(
      await refused(
        restoreCopy({ fetch: (to) => fs.copyFile(archive, to), folder })
      ),
      /damaged/
    );
    t.deepEqual(await fs.readdir(folder), [], 'nothing is left behind');
  });
});
