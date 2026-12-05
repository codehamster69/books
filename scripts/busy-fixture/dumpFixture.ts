/**
 * Writes the made-up Busy company in importers/busy/tests/busyFixture.ts as a
 * plain table dump that MakeBusyFixture.java turns into real Access (Jet 4)
 * .bds files, the format Busy keeps its data in. Run through ./make.sh.
 */
import fs from 'fs';
import type { BusyRow, BusyYear } from '../../importers/busy/convert';
import { company } from '../../importers/busy/tests/busyFixture';

type Column = [name: string, type: 'LONG' | 'DOUBLE' | 'TEXT' | 'DATE'];

// Column types as in Busy's own files. Extra columns that Ledra does not
// read (Alias, Narration3) prove that the reader picks columns by name.
const schema: Record<string, Column[]> = {
  Master1: [
    ['Code', 'LONG'],
    ['MasterType', 'LONG'],
    ['Name', 'TEXT'],
    ['Alias', 'TEXT'],
    ['ParentGrp', 'LONG'],
    ['CM1', 'LONG'],
    ['HSNCode', 'TEXT'],
  ],
  MasterAddressInfo: [
    ['MasterCode', 'LONG'],
    ['Address1', 'TEXT'],
    ['Address2', 'TEXT'],
    ['Address3', 'TEXT'],
    ['Address4', 'TEXT'],
    ['TelNo', 'TEXT'],
    ['Mobile', 'TEXT'],
    ['Email', 'TEXT'],
    ['ITPAN', 'TEXT'],
    ['GSTNo', 'TEXT'],
    ['StateCodeLong', 'LONG'],
    ['PINCode', 'TEXT'],
  ],
  Folio1: [
    ['MasterCode', 'LONG'],
    ['D1', 'DOUBLE'],
    ['D3', 'DOUBLE'],
  ],
  Tran1: [
    ['VchCode', 'LONG'],
    ['VchType', 'LONG'],
    ['Date', 'DATE'],
    ['VchNo', 'TEXT'],
    ['MasterCode1', 'LONG'],
  ],
  Tran2: [
    ['VchCode', 'LONG'],
    ['RecType', 'LONG'],
    ['SrNo', 'LONG'],
    ['MasterCode1', 'LONG'],
    ['Value1', 'DOUBLE'],
    ['Value3', 'DOUBLE'],
    ['D2', 'DOUBLE'],
    ['CM2', 'LONG'],
    ['ShortNar', 'TEXT'],
  ],
  VchOtherInfo: [
    ['VchCode', 'LONG'],
    ['PurchaseBillNo', 'TEXT'],
    ['Narration1', 'TEXT'],
    ['Narration2', 'TEXT'],
    ['Narration3', 'TEXT'],
  ],
};

const tableOf: Record<string, keyof BusyYear> = {
  Master1: 'masters',
  MasterAddressInfo: 'addresses',
  Folio1: 'folio',
  Tran1: 'vouchers',
  Tran2: 'lines',
  VchOtherInfo: 'otherInfo',
};

function cell(value: unknown): string {
  if (value === undefined || value === null) return '\\N';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n');
}

function dumpTable(name: string, columns: Column[], rows: BusyRow[]) {
  let out = `TABLE\t${name}\n`;
  out += `COLS\t${columns.map(([c, type]) => `${c}:${type}`).join('\t')}\n`;
  for (const row of rows) {
    out += `ROW\t${columns.map(([c]) => cell(row[c])).join('\t')}\n`;
  }
  return out;
}

let out = 'FILE\tdb.bds\n';
out += dumpTable(
  'Company',
  [
    ['Name', 'TEXT'],
    ['BegFY', 'DATE'],
  ],
  [{ Name: company.companyName, BegFY: new Date('2023-04-01') }]
);
for (const year of company.years) {
  out += `FILE\tdb1${year.yearStart!.slice(0, 4)}.bds\n`;
  for (const [table, columns] of Object.entries(schema)) {
    // The older year mimics a Busy release without the HSNCode column.
    const cols =
      year.yearStart === '2023-04-01'
        ? columns.filter(([c]) => c !== 'HSNCode')
        : columns;
    out += dumpTable(table, cols, year[tableOf[table]] as BusyRow[]);
  }
}
fs.writeFileSync(process.argv[2], out);
