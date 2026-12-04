import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { getXlsxData, getXlsxMatrix } from 'reports/commonExporter';
import { DayBook } from 'reports/DayBook/DayBook';
import { TrialBalance } from 'reports/TrialBalance/TrialBalance';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  getCsvExportData,
  getExportFields,
  getXlsxExportData,
} from 'src/utils/export';
import { parseCSV } from 'utils/csvParser';
import { parseXLSX } from 'utils/xlsx';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('post a journal entry', async (t) => {
  const pick = async (rootType: string) =>
    (
      await fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['name'],
        filters: { rootType, isGroup: false },
        limit: 1,
      })
    )[0]?.name as string;

  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date: DateTime.fromISO('2024-08-02').toJSDate(),
    accounts: [
      {
        account: await pick('Expense'),
        debit: fyo.pesa('1234.5'),
        credit: fyo.pesa(0),
      },
      {
        account: await pick('Income'),
        debit: fyo.pesa(0),
        credit: fyo.pesa('1234.5'),
      },
    ],
  });
  await doc.sync();
  await doc.submit();
  t.ok(doc.submitted);
});

test('day book exports to Excel with numbers kept numeric', async (t) => {
  const report = new DayBook(fyo);
  await report.initialize();
  await report.set('fromDate', '2024-08-01');
  await report.set('toDate', '2024-08-31');
  await report.setReportData();

  const matrix = getXlsxMatrix(report);
  t.equal(matrix[0][0], report.title, 'title row');
  const headerIndex = matrix.findIndex(
    (row) =>
      row.length === report.columns.length && row[0] === report.columns[0].label
  );
  t.ok(headerIndex > 0, 'column labels follow the title block');
  t.ok(
    matrix
      .slice(0, headerIndex)
      .some((r) => String(r[0]).includes('2024-08-01')),
    'filters are listed'
  );

  const numbers = matrix
    .slice(headerIndex + 1)
    .flat()
    .filter((v) => typeof v === 'number');
  t.ok(numbers.includes(1234.5), 'amount is a number, not text');

  const parsed = await parseXLSX(await getXlsxData(report));
  t.equal(parsed[headerIndex][0], report.columns[0].label, 'workbook opens');
  t.end();
});

test('trial balance keeps the account tree indent', async (t) => {
  const report = new TrialBalance(fyo);
  report.fromDate = '2024-04-01';
  report.toDate = '2025-03-31';
  await report.initialize();
  await report.setReportData();

  const matrix = getXlsxMatrix(report);
  t.ok(
    matrix.some((row) => typeof row[0] === 'string' && /^ {4}\S/.test(row[0])),
    'child accounts are indented'
  );
  t.end();
});

test('list export to Excel matches the CSV layout', async (t) => {
  const schema = fyo.schemaMap[ModelNameEnum.Account]!;
  const fields = getExportFields(schema.fields);
  const csv = await getCsvExportData(schema.name, fields, [], 20, {}, fyo);
  const xlsx = await getXlsxExportData(schema.name, fields, [], 20, {}, fyo);
  const fromCsv = parseCSV(csv);
  const fromXlsx = await parseXLSX(xlsx);
  t.deepEqual(
    fromXlsx.slice(0, 2),
    fromCsv.slice(0, 2),
    'labels and import keys rows'
  );
  t.equal(fromXlsx.length, fromCsv.length, 'same number of rows');
  t.end();
});

closeTestFyo(fyo, __filename);
