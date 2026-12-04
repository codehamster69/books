import fs from 'fs/promises';
import path from 'path';
import type { BusyCompanyData, BusyRow, BusyYear } from './convert';

// Only the columns the converter uses cross to the renderer.
const columns = {
  Master1: ['Code', 'MasterType', 'Name', 'ParentGrp', 'CM1', 'HSNCode'],
  MasterAddressInfo: [
    'MasterCode',
    'Address1',
    'Address2',
    'Address3',
    'Address4',
    'TelNo',
    'Mobile',
    'Email',
    'ITPAN',
    'GSTNo',
    'StateCodeLong',
    'PINCode',
  ],
  Folio1: ['MasterCode', 'D1', 'D3'],
  Tran1: ['VchCode', 'VchType', 'Date', 'VchNo', 'MasterCode1'],
  Tran2: [
    'VchCode',
    'RecType',
    'SrNo',
    'MasterCode1',
    'Value1',
    'Value3',
    'D2',
    'CM2',
    'ShortNar',
  ],
  VchOtherInfo: ['VchCode', 'PurchaseBillNo', 'Narration1', 'Narration2'],
} as const;

type Reader = {
  getTableNames(): string[];
  getTable(name: string): {
    getColumnNames(): string[];
    getData(options?: { columns?: string[] }): BusyRow[];
  };
};

async function openReader(buffer: Buffer): Promise<Reader> {
  // mdb-reader is an ES module; the main process bundle resolves it at build.
  const { default: MDBReader } = await import('mdb-reader');
  try {
    return new MDBReader(buffer);
  } catch (error) {
    throw new Error(
      `Could not open the Busy file: ${
        error instanceof Error ? error.message : String(error)
      }. If the company has a password, remove it in Busy and back it up again.`
    );
  }
}

function table(reader: Reader, name: keyof typeof columns): BusyRow[] {
  if (!reader.getTableNames().includes(name)) return [];
  // Older Busy releases lack some columns (HSNCode, for one).
  const busyTable = reader.getTable(name);
  const present = new Set(busyTable.getColumnNames());
  return busyTable.getData({
    columns: columns[name].filter((column) => present.has(column)),
  });
}

async function readFile(
  file: string,
  buffer: Buffer,
  data: BusyCompanyData
): Promise<void> {
  const reader = await openReader(buffer);
  const names = reader.getTableNames();
  if (names.includes('Company')) {
    const [company] = reader.getTable('Company').getData({ columns: ['Name'] });
    const name = typeof company?.Name === 'string' ? company.Name.trim() : '';
    if (name) data.companyName = name;
  }
  if (!names.includes('Tran1') || !names.includes('Master1')) return;

  // Busy names each year's file db1YYYY.bds, YYYY being the year it starts.
  const year = /^db1(\d{4})\.bds$/i.exec(path.basename(file))?.[1];
  const entry: BusyYear = {
    file: path.basename(file),
    yearStart: year ? `${year}-04-01` : undefined,
    masters: table(reader, 'Master1'),
    addresses: table(reader, 'MasterAddressInfo'),
    folio: table(reader, 'Folio1'),
    vouchers: table(reader, 'Tran1'),
    lines: table(reader, 'Tran2'),
    otherInfo: table(reader, 'VchOtherInfo'),
  };
  data.years.push(entry);
}

/** Reads Busy company files: `.bds` files, or a Busy backup `.zip` of them. */
export async function readBusyFiles(
  filePaths: string[]
): Promise<BusyCompanyData> {
  const data: BusyCompanyData = { years: [] };
  for (const filePath of filePaths) {
    const buffer = await fs.readFile(filePath);
    if (/\.zip$/i.test(filePath)) {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(buffer);
      const entries = Object.values(zip.files).filter(
        (entry) => !entry.dir && /\.bds$/i.test(entry.name)
      );
      for (const entry of entries) {
        await readFile(entry.name, await entry.async('nodebuffer'), data);
      }
    } else {
      await readFile(filePath, buffer, data);
    }
  }
  if (!data.years.length) {
    throw new Error(
      'No Busy year data was found. Choose the db1YYYY.bds files from the ' +
        'company folder (for example C:\\BusyWin\\DATA\\COMP0001), or a Busy backup zip.'
    );
  }
  return data;
}
