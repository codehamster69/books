/**
 * A small Excel 97-2003 (.xls) writer: one sheet, every cell text. BIFF8
 * records ([MS-XLS]) in an OLE2 compound file ([MS-CFB]).
 */

const MAX_RECORD = 8224;
const SECTOR = 512;
const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;
const FAT_SECTOR = 0xfffffffd;

const u16 = (...values: number[]) =>
  values.flatMap((v) => [v & 0xff, (v >>> 8) & 0xff]);
const u32 = (...values: number[]) =>
  values.flatMap((v) => u16(v & 0xffff, v >>> 16));
const chars = (text: string) =>
  u16(...Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)));

const record = (id: number, data: number[] = []) => [
  ...u16(id, data.length),
  ...data,
];
const bof = (type: number) =>
  record(0x0809, [...u16(0x0600, type, 0x0dbb, 0x07cc), ...u32(0x41, 6)]);
const eof = () => record(0x000a);

function append(target: number[], source: number[]) {
  for (const byte of source) {
    target.push(byte);
  }
}

/** The shared string table, split into CONTINUE records where it is long. */
function getSst(strings: string[], uses: number): number[] {
  const out: number[] = [];
  let id = 0x00fc;
  let data = u32(uses, strings.length);
  const flush = () => {
    append(out, record(id, data));
    id = 0x003c;
    data = [];
  };

  for (const text of strings) {
    // A string's header stays in one record with its first character.
    if (data.length + 5 > MAX_RECORD) {
      flush();
    }
    append(data, [...u16(text.length), 1]);
    for (let i = 0; i < text.length; i++) {
      if (data.length + 2 > MAX_RECORD) {
        flush();
        data.push(1); // the rest is UTF-16 too
      }
      append(data, u16(text.charCodeAt(i)));
    }
  }
  flush();
  return out;
}

function getWorkbook(sheetName: string, rows: string[][]): number[] {
  const columns = Math.max(0, ...rows.map((row) => row.length));
  if (rows.length > 65536 || columns > 256) {
    throw new Error('Too many rows or columns for an xls file.');
  }

  const strings: string[] = [];
  const indices = new Map<string, number>();
  const cells: number[] = [];
  let uses = 0;
  rows.forEach((row, r) =>
    row.forEach((value, c) => {
      const text = value.slice(0, 32767);
      let index = indices.get(text);
      if (index === undefined) {
        index = strings.push(text) - 1;
        indices.set(text, index);
      }
      uses += 1;
      append(cells, record(0x00fd, [...u16(r, c, 16), ...u32(index)]));
    })
  );

  const name = sheetName.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Sheet1';
  const font = record(0x0031, [
    ...u16(200, 0, 0x7fff, 400, 0),
    ...[0, 0, 0, 0, 5, 1],
    ...chars('Arial'),
  ]);
  // Format 49 is the built-in text format '@'.
  const xf = (format: number, flags: number, used: number) =>
    record(0x00e0, [
      ...u16(0, format, flags),
      ...[0x20, 0, 0, used],
      ...u32(0, 0),
      ...u16(0x20c0),
    ]);

  const head = [
    ...bof(0x0005),
    ...record(0x0042, u16(1200)),
    ...record(0x003d, u16(0, 0, 0x4000, 0x2000, 0x38, 0, 0, 1, 600)),
    ...font,
    ...font,
    ...font,
    ...font,
    // Fifteen style formats and the default cell format, then the text one.
    ...Array.from({ length: 15 }, () => xf(0, 0xfff5, 0)).flat(),
    ...xf(0, 0x0001, 0),
    ...xf(49, 0x0001, 0x04),
    ...record(0x0293, [...u16(0x8000), 0, 0xff]),
  ];
  const sst = getSst(strings, uses);
  const boundSheet = (offset: number) =>
    record(0x0085, [...u32(offset), 0, 0, name.length, 1, ...chars(name)]);
  const offset = head.length + boundSheet(0).length + sst.length + eof().length;

  const sheet = [
    ...bof(0x0010),
    ...record(0x0200, [...u32(0, rows.length), ...u16(0, columns, 0)]),
    ...(columns ? record(0x007d, u16(0, columns - 1, 24 * 256, 16, 0, 0)) : []),
  ];
  append(sheet, cells);
  append(sheet, record(0x023e, [...u16(0x06b6, 0, 0, 64, 0, 0, 0), ...u32(0)]));
  append(sheet, eof());

  const workbook = head.concat(boundSheet(offset));
  append(workbook, sst);
  append(workbook, eof());
  append(workbook, sheet);
  return workbook;
}

function getDirectoryEntry(
  name: string,
  type: number,
  child: number,
  start: number,
  size: number
): number[] {
  const entry = chars(name);
  const nameSize = name ? entry.length + 2 : 0;
  while (entry.length < 64) {
    entry.push(0);
  }
  append(entry, [...u16(nameSize), type, type ? 1 : 0]);
  append(entry, u32(FREE, FREE, child));
  append(entry, new Array<number>(36).fill(0));
  append(entry, u32(start, size, 0));
  return entry;
}

export function generateXLS(sheetName: string, rows: string[][]): Uint8Array {
  const workbook = getWorkbook(sheetName, rows);
  // Streams under 4096 bytes would have to go in a mini stream.
  const size = Math.max(4096, Math.ceil(workbook.length / SECTOR) * SECTOR);
  const dataSectors = size / SECTOR;
  const perSector = SECTOR / 4;
  let fatSectors = 1;
  while (fatSectors * perSector < dataSectors + 1 + fatSectors) {
    fatSectors += 1;
  }
  if (fatSectors > 109) {
    throw new Error('Too much data for an xls file.');
  }

  const directoryStart = dataSectors;
  const fatStart = directoryStart + 1;
  const header = [
    ...[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
    ...new Array<number>(16).fill(0),
    ...u16(0x3e, 3, 0xfffe, 9, 6, 0, 0, 0),
    ...u32(0, fatSectors, directoryStart, 0, 4096),
    ...u32(END_OF_CHAIN, 0, END_OF_CHAIN, 0),
    ...Array.from({ length: 109 }, (_, i) =>
      u32(i < fatSectors ? fatStart + i : FREE)
    ).flat(),
  ];

  const fat = Array.from({ length: fatSectors * perSector }, (_, i) => {
    if (i < dataSectors - 1) {
      return i + 1;
    }
    if (i <= directoryStart) {
      return END_OF_CHAIN;
    }
    return i < fatStart + fatSectors ? FAT_SECTOR : FREE;
  });

  const directory = [
    ...getDirectoryEntry('Root Entry', 5, 1, END_OF_CHAIN, 0),
    ...getDirectoryEntry('Workbook', 2, FREE, 0, size),
    ...getDirectoryEntry('', 0, FREE, 0, 0),
    ...getDirectoryEntry('', 0, FREE, 0, 0),
  ];

  const file = new Uint8Array(SECTOR * (1 + dataSectors + 1 + fatSectors));
  file.set(header);
  file.set(workbook, SECTOR);
  file.set(directory, SECTOR * (1 + directoryStart));
  file.set(
    fat.flatMap((value) => u32(value)),
    SECTOR * (1 + fatStart)
  );
  return file;
}
