import JSZip from 'jszip';
import test from 'tape';
import {
  generateCSV,
  guardFormulas,
  parseCSV,
  unguardFormulas,
} from '../csvParser';
import { generateXLSX, parseXLSX } from '../xlsx';

const matrix = [
  ['Name', 'GSTIN', 'Note', 'Amount', 'Empty', 'Last'],
  ['Acme & Sons <Pvt>', '27AAPFU0939F1ZV', 'say "hi", ok', '0012.50', '', 'x'],
  ['Line\nbreak', '0042', "it's", '-3', '', ''],
];

test('xlsx round trips and equals the same data as csv', async (t) => {
  const bytes = await generateXLSX([{ name: 'Data', rows: matrix }]);
  const fromXlsx = await parseXLSX(bytes);
  t.deepEqual(fromXlsx, matrix, 'xlsx round trip');

  const fromCsv = parseCSV(generateCSV(matrix));
  t.deepEqual(fromXlsx, fromCsv, 'xlsx rows identical to csv rows');
  t.end();
});

test('xlsx reads only the first sheet', async (t) => {
  const bytes = await generateXLSX([
    { name: 'First', rows: [['a', 'b']] },
    { name: 'Second', rows: [['c', 'd']] },
  ]);
  t.deepEqual(await parseXLSX(bytes), [['a', 'b']]);
  t.end();
});

test('xlsx reads excel style shared strings, numbers, dates, gaps', async (t) => {
  const zip = new JSZip();
  zip.file(
    'xl/workbook.xml',
    '<workbook xmlns:r="x"><sheets><sheet name="S" sheetId="1" r:id="rId9"/></sheets></workbook>'
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<Relationships><Relationship Id="rId9" Type="t" Target="worksheets/data.xml"/></Relationships>'
  );
  zip.file(
    'xl/sharedStrings.xml',
    '<sst><si><t>Date</t></si><si><r><t>Rich </t></r><r><t>text</t></r></si></sst>'
  );
  zip.file(
    'xl/styles.xml',
    '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'
  );
  zip.file(
    'xl/worksheets/data.xml',
    '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
      '<row r="3"><c r="A3" s="1"><v>45383</v></c><c r="B3"><v>259.6</v></c><c r="C3" t="b"><v>1</v></c></row>' +
      '</sheetData></worksheet>'
  );
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  t.deepEqual(await parseXLSX(bytes), [
    ['Date', '', 'Rich text'],
    ['', '', ''],
    ['2024-04-01', '259.6', 'TRUE'],
  ]);
  t.end();
});

test('xlsx rejects non xlsx data', async (t) => {
  try {
    await parseXLSX(new TextEncoder().encode('a,b\n1,2'));
    t.fail('should throw');
  } catch {
    t.pass('throws');
  }
  t.end();
});

test('csv: text that Excel would run as a formula is guarded', (t) => {
  const row = [
    '=HYPERLINK("http://x","a")',
    ' @SUM(A1)',
    '+cmd|calc',
    '-120.50',
    '+91 98000 00000',
    'Pen - blue',
    -5,
    null,
  ];
  const [guarded] = guardFormulas([row]);
  t.deepEqual(guarded, [
    `'=HYPERLINK("http://x","a")`,
    "' @SUM(A1)",
    "'+cmd|calc",
    ...row.slice(3),
  ]);
  const text = row.slice(0, 6) as string[];
  t.deepEqual(
    unguardFormulas(parseCSV(generateCSV(guardFormulas([text])))),
    [text],
    'imports back unchanged'
  );
  t.end();
});
