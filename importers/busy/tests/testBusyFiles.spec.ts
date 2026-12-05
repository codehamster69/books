import fs from 'fs/promises';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import test from 'tape';
import { convertBusy } from '../convert';
import type { BusyYear } from '../convert';
import { readBusyFiles } from '../readBusy';
import { company } from './busyFixture';

/**
 * Real Busy files, not just tables: fixtures/demo-busy-backup.zip is the
 * made-up company in busyFixture.ts written as Access (Jet 4) .bds files by
 * scripts/busy-fixture/make.sh, laid out like a Busy backup (db.bds with the
 * company, then db1YYYY.bds per year). The 2023 file has no HSNCode column,
 * like older Busy releases, and every file has extra columns Ledra ignores.
 */

async function rejects(
  t: test.Test,
  promise: Promise<unknown>,
  re: RegExp,
  msg?: string
) {
  try {
    await promise;
    t.fail(msg ?? `should reject with ${re}`);
  } catch (error) {
    t.match(String(error), re, msg);
  }
}

const backup = path.join(__dirname, 'fixtures', 'demo-busy-backup.zip');

// What reading the files should give: the fixture, minus the column the
// older year's file lacks.
function expected() {
  const years = company.years.map(
    (year): BusyYear =>
      year.yearStart === '2023-04-01'
        ? {
            ...year,
            masters: year.masters.map((row) => {
              const { HSNCode: _hsn, ...rest } = row;
              return rest;
            }),
          }
        : year
  );
  return convertBusy({ companyName: company.companyName, years });
}

test('reads a Busy backup zip and converts it like the tables it holds', async (t) => {
  const data = await readBusyFiles([backup]);
  t.equal(data.companyName, 'Demo Hardware', 'company name from db.bds');
  t.deepEqual(
    data.years.map((y) => [y.file, y.yearStart]).sort(),
    [
      ['db12023.bds', '2023-04-01'],
      ['db12024.bds', '2024-04-01'],
    ],
    'one entry per year file, year from the file name'
  );
  const year2023 = data.years.find((y) => y.file === 'db12023.bds')!;
  t.notOk('HSNCode' in year2023.masters[0], 'older file without HSNCode reads');
  t.notOk(
    'Alias' in year2023.masters[0],
    'columns Ledra does not use stay out'
  );
  t.ok(
    year2023.vouchers.every((v) => v.Date instanceof Date),
    'voucher dates are dates'
  );

  const fromFiles = convertBusy(data);
  t.deepEqual(fromFiles, expected(), 'same result as the tables themselves');

  const party = fromFiles.masters.ledgers.find(
    (l) => l.name === 'Asha Traders'
  );
  t.deepEqual(
    party?.address,
    ['12 Market Road', 'गांधी चौक'],
    'Unicode text survives'
  );
  t.ok(
    fromFiles.masters.stockItems.some(
      (i) => i.name === 'Steel Bolt' && i.hsnCode === '7318'
    ),
    'HSN code comes from the year that has it'
  );
});

test('reads the .bds files picked one by one', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'busy-'));
  const zip = await JSZip.loadAsync(await fs.readFile(backup));
  const files: string[] = [];
  for (const entry of Object.values(zip.files)) {
    const file = path.join(dir, entry.name);
    await fs.writeFile(file, await entry.async('nodebuffer'));
    files.push(file);
  }
  const data = await readBusyFiles(files);
  t.deepEqual(convertBusy(data), expected(), 'same as from the zip');

  // db.bds alone has no year data.
  await rejects(
    t,
    readBusyFiles([path.join(dir, 'db.bds')]),
    /No Busy year data/,
    'company file alone is refused with a hint'
  );
  await rejects(
    t,
    readBusyFiles([backup.replace('.zip', '.txt')]),
    /ENOENT/,
    'missing file'
  );
  await fs.rm(dir, { recursive: true });
});

test('a file that is not an Access database gets a clear message', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'busy-'));
  const file = path.join(dir, 'db12023.bds');
  await fs.writeFile(file, 'not a database');
  await rejects(t, readBusyFiles([file]), /Could not open the Busy file/);
  await fs.rm(dir, { recursive: true });
});

test('dates do not shift in Indian time', async (t) => {
  // Busy stores dates without a zone; IST is ahead of UTC, which once made
  // midnight dates read as the previous day in other importers.
  const tz = process.env.TZ;
  process.env.TZ = 'Asia/Kolkata';
  const data = await readBusyFiles([backup]);
  process.env.TZ = tz;
  const { vouchers } = convertBusy(data);
  const sale = vouchers.find((v) => v.number === '1/23');
  t.equal(sale?.date, '2023-05-10');
});
