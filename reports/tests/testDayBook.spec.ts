import { DateTime } from 'luxon';
import { getItem, getStockMovement } from 'models/inventory/tests/helpers';
import { MovementTypeEnum } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import { DayBook } from 'reports/DayBook/DayBook';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { unitsFromDecimal } from 'utils/exactMoney';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const accounts = { debit: '', credit: '' };

test('pick accounts for posted vouchers', async (t) => {
  const pick = async (rootType: string) => {
    const rows = await fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name'],
      filters: { rootType, isGroup: false },
      limit: 1,
    });
    return rows[0]?.name as string;
  };

  accounts.debit = await pick('Expense');
  accounts.credit = await pick('Income');
  t.ok(accounts.debit, 'debit account exists');
  t.ok(accounts.credit, 'credit account exists');
});

test('post day book fixture vouchers', async (t) => {
  const entries = [
    { date: '2024-08-02', amount: '12.34' },
    { date: '2024-08-03', amount: '0.29' },
    { date: '2024-08-04', amount: '7.01', cancel: true },
    { date: '2024-09-02', amount: '3.33' },
  ];

  for (const { date, amount, cancel } of entries) {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
      entryType: 'Journal Entry',
      date: DateTime.fromISO(date).toJSDate(),
      accounts: [
        {
          account: accounts.debit,
          debit: fyo.pesa(amount),
          credit: fyo.pesa(0),
        },
        {
          account: accounts.credit,
          debit: fyo.pesa(0),
          credit: fyo.pesa(amount),
        },
      ],
    });
    await doc.sync();
    await doc.submit();
    if (cancel) {
      await doc.cancel();
    }
  }

  t.equal(
    await fyo.db.count(ModelNameEnum.JournalEntry),
    entries.length,
    'all vouchers saved'
  );
});

function detailRows(report: DayBook) {
  const columnIndex = report.columns.findIndex(
    (column) => column.fieldname === 'referenceName'
  );
  return report.reportData.filter((row) => {
    const name = row.cells[columnIndex]?.rawValue;
    return typeof name === 'string' && name.length > 0;
  });
}

function rawValue(
  report: DayBook,
  row: typeof report.reportData[number],
  fieldname: string
) {
  const index = report.columns.findIndex(
    (column) => column.fieldname === fieldname
  );
  return row.cells[index]?.rawValue;
}

test('day book lists one exact balanced row per posted voucher with filters and paging', async (t) => {
  const report = new DayBook(fyo);
  report.fromDate = '2024-08-01';
  report.toDate = '2024-09-01';
  report.referenceType = 'All';
  await report.initialize();

  let rows = detailRows(report);
  t.equal(
    rows.length,
    2,
    'in-period rows include each active voucher once and omit cancelled voucher'
  );
  const amounts = rows.map((row) => ({
    debit: unitsFromDecimal(String(rawValue(report, row, 'debit'))),
    credit: unitsFromDecimal(String(rawValue(report, row, 'credit'))),
  }));
  t.deepEqual(
    amounts,
    [
      { debit: unitsFromDecimal('0.29'), credit: unitsFromDecimal('0.29') },
      { debit: unitsFromDecimal('12.34'), credit: unitsFromDecimal('12.34') },
    ],
    'each voucher retains exact paisa debit and credit totals'
  );
  t.equal(
    rawValue(report, rows[0], 'party'),
    accounts.debit,
    'first account is shown when the voucher has no party'
  );
  t.deepEqual(
    rows[0].document,
    {
      schemaName: ModelNameEnum.JournalEntry,
      name: rawValue(report, rows[0], 'referenceName'),
    },
    'voucher row points to the submitted document'
  );

  report.referenceType = ModelNameEnum.JournalEntry;
  await report.updateData('referenceType');
  t.equal(
    detailRows(report).length,
    2,
    'reference type filter returns matching vouchers'
  );

  report.referenceType = ModelNameEnum.Payment;
  await report.updateData('referenceType');
  t.equal(
    detailRows(report).length,
    0,
    'reference type filter excludes other voucher types'
  );

  report.referenceType = 'All';
  report.pageSize = 1;
  await report.updateData();
  t.equal(
    detailRows(report).length,
    1,
    'page size limits displayed voucher rows'
  );
  t.equal(report.rowCount, 2, 'pagination count covers all matching vouchers');

  await report.setPage(2);
  rows = detailRows(report);
  t.equal(rows.length, 1, 'second page contains the remaining voucher');
  const secondDate = rawValue(report, rows[0], 'date');
  t.equal(secondDate, '2024-08-02', 'second page contains the older voucher');
  t.equal(
    (await report.getOutputData()).length,
    2,
    'print and export include both pages'
  );
  t.equal(report.page, 2, 'output leaves the current page selected');
});

test('Day Book starts with today as its date range', async (t) => {
  const report = new DayBook(fyo);
  await report.initialize();
  const today = DateTime.now().toISODate();
  t.equal(report.fromDate, today);
  t.equal(report.toDate, today);
});

test('Day Book includes stock-only vouchers on the selected local day', async (t) => {
  const item = 'Day Book Stock Item';
  await fyo.doc.getNewDoc(ModelNameEnum.Item, getItem(item, 1)).sync();
  const receipt = (date: DateTime) =>
    getStockMovement(
      MovementTypeEnum.MaterialReceipt,
      date.toJSDate(),
      [{ item, to: 'Stores', rate: 1, quantity: 1 }],
      fyo
    );
  const date = DateTime.local(2024, 8, 5);
  const posted = await receipt(date.endOf('day'));
  await posted.sync();
  await posted.submit();
  const tomorrow = await receipt(date.plus({ days: 1 }));
  await tomorrow.sync();
  await tomorrow.submit();
  const draft = await receipt(date);
  await draft.sync();

  const report = new DayBook(fyo);
  report.fromDate = report.toDate = date.toISODate();
  await report.initialize();
  const rows = detailRows(report);
  t.equal(rows.length, 1, 'one submitted stock movement in range');
  t.equal(rawValue(report, rows[0], 'referenceName'), posted.name);
  t.equal(rawValue(report, rows[0], 'date'), date.toISODate());
  t.equal(unitsFromDecimal(String(rawValue(report, rows[0], 'debit'))), 0n);
  t.equal(unitsFromDecimal(String(rawValue(report, rows[0], 'credit'))), 0n);
});

closeTestFyo(fyo, __filename);
