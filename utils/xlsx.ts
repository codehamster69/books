/**
 * Minimal .xlsx (OOXML) reader and writer built on JSZip.
 *
 * - `generateXLSX` writes sheets of plain text cells (inline strings), so
 *   values like GSTINs, HSN codes and leading zeros are never reinterpreted.
 * - `parseXLSX` reads the first sheet into a string matrix, resolving shared
 *   strings, inline strings, booleans and (styled) date serials, so that it
 *   matches what `parseCSV` would give for the same data.
 */
import JSZip from 'jszip';

export type XLSXSheet = { name: string; rows: (string | number | null)[][] };

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export async function generateXLSX(sheets: XLSXSheet[]): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${
              i + 1
            }.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      '</Types>'
  );
  zip.file(
    '_rels/.rels',
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  );
  zip.file(
    'xl/workbook.xml',
    `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>` +
      sheets
        .map(
          (s, i) =>
            `<sheet name="${escapeXML(getSheetName(s.name))}" sheetId="${
              i + 1
            }" r:id="rId${i + 1}"/>`
        )
        .join('') +
      '</sheets></workbook>'
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${
              i + 1
            }" Type="${NS_REL}/worksheet" Target="worksheets/sheet${
              i + 1
            }.xml"/>`
        )
        .join('') +
      '</Relationships>'
  );

  sheets.forEach((sheet, i) => {
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, getSheetXML(sheet.rows));
  });

  return await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
  });
}

export async function parseXLSX(
  data: Uint8Array | ArrayBuffer
): Promise<string[][]> {
  const zip = await JSZip.loadAsync(data);
  const read = async (path: string) => zip.file(path)?.async('string');

  const workbook = await read('xl/workbook.xml');
  if (!workbook) {
    throw new Error('Not a valid xlsx file: workbook.xml missing');
  }

  const sheetPath = await getFirstSheetPath(workbook, read);
  const sheetXML = await read(sheetPath);
  if (!sheetXML) {
    throw new Error(`Not a valid xlsx file: ${sheetPath} missing`);
  }

  const shared = getSharedStrings((await read('xl/sharedStrings.xml')) ?? '');
  const dateStyles = getDateStyleIndices((await read('xl/styles.xml')) ?? '');
  return getMatrix(sheetXML, shared, dateStyles);
}

async function getFirstSheetPath(
  workbook: string,
  read: (path: string) => Promise<string | undefined>
): Promise<string> {
  const sheetTag = /<(?:\w+:)?sheet\b[^>]*>/.exec(workbook)?.[0];
  const rId = sheetTag ? getAttr(sheetTag, 'r:id') : undefined;
  const rels = (await read('xl/_rels/workbook.xml.rels')) ?? '';

  for (const rel of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    if (rId && getAttr(rel, 'Id') === rId) {
      const target = getAttr(rel, 'Target') ?? '';
      return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    }
  }

  return 'xl/worksheets/sheet1.xml';
}

function getSharedStrings(xml: string): string[] {
  const items = xml.match(/<(?:\w+:)?si\b[^>]*>[\s\S]*?<\/(?:\w+:)?si>/g) ?? [];
  return items.map(getTextOfNode);
}

/**
 * Concatenates `<t>` elements (rich text has several), ignoring phonetic runs
 */
function getTextOfNode(xml: string): string {
  xml = xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
  const parts = xml.match(/<(?:\w+:)?t\b[^>]*>[\s\S]*?<\/(?:\w+:)?t>/g) ?? [];
  return parts
    .map((p) => unescapeXML(p.replace(/^<[^>]*>|<\/[^>]*>$/g, '')))
    .join('');
}

const builtInDateFormats = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47,
]);

function getDateStyleIndices(xml: string): Set<number> {
  const customDate = new Set<number>();
  for (const tag of xml.match(/<numFmt\b[^>]*>/g) ?? []) {
    const id = Number(getAttr(tag, 'numFmtId'));
    const code = (getAttr(tag, 'formatCode') ?? '')
      .replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
      .toLowerCase();
    if (/[ymdhs]/.test(code)) {
      customDate.add(id);
    }
  }

  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  const styles = new Set<number>();
  (cellXfs.match(/<xf\b[^>]*>/g) ?? []).forEach((xf, index) => {
    const id = Number(getAttr(xf, 'numFmtId'));
    if (builtInDateFormats.has(id) || customDate.has(id)) {
      styles.add(index);
    }
  });

  return styles;
}

function getMatrix(
  xml: string,
  shared: string[],
  dateStyles: Set<number>
): string[][] {
  const matrix: string[][] = [];
  const rows = xml.match(
    /<(?:\w+:)?row\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?row>)/g
  );

  let rowIndex = -1;
  for (const rowXML of rows ?? []) {
    const rowTag = /^<[^>]*>/.exec(rowXML)?.[0] ?? '';
    const r = Number(getAttr(rowTag, 'r'));
    rowIndex = r > 0 ? r - 1 : rowIndex + 1;

    const cells =
      rowXML.match(/<(?:\w+:)?c\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?c>)/g) ?? [];

    let colIndex = -1;
    const row: string[] = [];
    for (const cellXML of cells) {
      const cellTag = /^<[^>]*>/.exec(cellXML)?.[0] ?? '';
      const ref = getAttr(cellTag, 'r');
      colIndex = ref ? getColumnIndex(ref) : colIndex + 1;

      const value = getCellValue(cellXML, cellTag, shared, dateStyles);
      while (row.length < colIndex) {
        row.push('');
      }
      row[colIndex] = value;
    }

    while (matrix.length < rowIndex) {
      matrix.push([]);
    }
    matrix[rowIndex] = row;
  }

  return trimMatrix(matrix);
}

/**
 * Drops trailing empty rows and pads rows to the same width, the way a
 * rectangular CSV would look.
 */
function trimMatrix(matrix: string[][]): string[][] {
  while (matrix.length && matrix[matrix.length - 1].every((c) => !c)) {
    matrix.pop();
  }

  let width = 0;
  for (const row of matrix) {
    let w = row.length;
    while (w > 0 && !row[w - 1]) {
      w--;
    }
    width = Math.max(width, w);
  }

  return matrix.map((row) => {
    const out = row.slice(0, width);
    while (out.length < width) {
      out.push('');
    }
    return out;
  });
}

function getCellValue(
  cellXML: string,
  cellTag: string,
  shared: string[],
  dateStyles: Set<number>
): string {
  const type = getAttr(cellTag, 't');
  if (type === 'inlineStr') {
    return getTextOfNode(cellXML);
  }

  const raw = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(cellXML)?.[1];
  if (raw === undefined) {
    return '';
  }

  const value = unescapeXML(raw);
  switch (type) {
    case 's':
      return shared[Number(value)] ?? '';
    case 'b':
      return value === '1' ? 'TRUE' : 'FALSE';
    case 'str':
    case 'e':
      return value;
  }

  const style = Number(getAttr(cellTag, 's'));
  if (dateStyles.has(style) && value !== '' && isFinite(Number(value))) {
    return getDateFromSerial(Number(value));
  }

  return value;
}

/**
 * Excel serial (1900 date system) to `YYYY-MM-DD` or ISO date time.
 * A cell's time is what the clock showed, so it carries no time zone.
 */
function getDateFromSerial(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const iso = new Date(ms).toISOString();
  return Number.isInteger(serial) ? iso.slice(0, 10) : iso.slice(0, 19);
}

function getColumnIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0].toUpperCase() ?? '';
  let index = 0;
  for (const c of letters) {
    index = index * 26 + (c.charCodeAt(0) - 64);
  }
  return index - 1;
}

function getColumnLetters(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

function getSheetXML(rows: XLSXSheet['rows']): string {
  const body = rows
    .map((row, r) => {
      const cells = row
        .map((value, c) => {
          if (value === null || value === '') {
            return '';
          }

          const ref = `${getColumnLetters(c)}${r + 1}`;
          if (typeof value === 'number') {
            return `<c r="${ref}"><v>${value}</v></c>`;
          }

          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXML(
            value
          )}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');

  const width = Math.max(0, ...rows.map((r) => r.length));
  const cols = width
    ? `<cols><col min="1" max="${width}" width="24" customWidth="1"/></cols>`
    : '';
  return `${XML_HEAD}<worksheet xmlns="${NS_MAIN}">${cols}<sheetData>${body}</sheetData></worksheet>`;
}

function getSheetName(name: string): string {
  return name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet';
}

function getAttr(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(
    tag
  );
  const value = match?.[2] ?? match?.[3];
  return value === undefined ? undefined : unescapeXML(value);
}

function escapeXML(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  );
}

function unescapeXML(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g,
    (_, e: string) => {
      switch (e) {
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'amp':
          return '&';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
      }
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return String.fromCodePoint(code);
    }
  );
}
