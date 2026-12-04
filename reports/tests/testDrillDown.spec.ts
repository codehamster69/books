import { ModelNameEnum } from 'models/types';
import { BalanceSheet } from 'reports/BalanceSheet/BalanceSheet';
import { GeneralLedger } from 'reports/GeneralLedger/GeneralLedger';
import { TrialBalance } from 'reports/TrialBalance/TrialBalance';
import { ReportRow } from 'reports/types';
import { getNextRowIndex } from 'src/utils/rowNavigation';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

/**
 * Tally-style drill-down: an account line in a statement opens that account's
 * ledger for the same period, and the ledger's closing balance must equal the
 * figure the user clicked on. Ledger lines open their vouchers.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const accounts = { cash: '', capital: '', income: '' };

test('row navigation skips folded and blank rows and stops at the ends', (t) => {
  const rows = [{}, { isEmpty: true }, { folded: true }, {}, {}];
  t.equal(getNextRowIndex(rows, -1, 1), 0, 'Down with nothing highlighted');
  t.equal(getNextRowIndex(rows, -1, -1), 4, 'Up with nothing highlighted');
  t.equal(getNextRowIndex(rows, 0, 1), 3, 'skips blank and folded rows');
  t.equal(getNextRowIndex(rows, 3, -1), 0, 'skips them going up too');
  t.equal(getNextRowIndex(rows, 4, 1), 4, 'stays on the last row');
  t.equal(getNextRowIndex(rows, 0, -1), 0, 'stays on the first row');
  t.equal(getNextRowIndex([], -1, 1), -1, 'empty list');
  t.equal(
    getNextRowIndex([{ isEmpty: true }], -1, 1),
    -1,
    'only blank rows: nothing to highlight'
  );
  t.end();
});

test('post vouchers before and inside the period', async (t) => {
  const pick = async (filters: Record<string, string | boolean>) => {
    const rows = await fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name'],
      filters: { ...filters, isGroup: false },
      limit: 1,
    });
    return rows[0]?.name as string;
  };
  accounts.cash = await pick({ accountType: 'Cash' });
  accounts.capital =
    (await pick({ rootType: 'Equity' })) ??
    (await pick({ rootType: 'Liability' }));
  accounts.income = await pick({ rootType: 'Income' });

  const entries: [string, string, string, string][] = [
    ['2023-06-15', 'cash', 'capital', '1000'],
    ['2024-05-10', 'cash', 'income', '250.50'],
    ['2024-11-02', 'cash', 'income', '99.25'],
    ['2025-06-01', 'cash', 'income', '5000'], // after the period
  ];
  for (const [date, dr, cr, amount] of entries) {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
      entryType: 'Journal Entry',
      date,
      accounts: [
        {
          account: accounts[dr as keyof typeof accounts],
          debit: fyo.pesa(amount),
          credit: fyo.pesa(0),
        },
        {
          account: accounts[cr as keyof typeof accounts],
          debit: fyo.pesa(0),
          credit: fyo.pesa(amount),
        },
      ],
    });
    await doc.sync();
    await doc.submit();
  }
  t.ok(accounts.cash && accounts.capital && accounts.income, 'accounts found');
});

async function openLedger(row: ReportRow) {
  const gl = new GeneralLedger(fyo);
  await gl.initialize();
  for (const [key, value] of Object.entries(row.drillDown!.filters)) {
    await gl.set(key, value, false);
  }
  await gl.updateData();
  return gl;
}

function ledgerClosing(gl: GeneralLedger) {
  const balance = gl.columns.findIndex((c) => c.fieldname === 'balance');
  const closing = gl.reportData.find((row) =>
    row.cells.some((cell) => cell.value === 'Closing')
  );
  return closing?.cells[balance]?.rawValue;
}

test('Balance Sheet account line opens its ledger with the same balance', async (t) => {
  const bs = new BalanceSheet(fyo);
  bs.basedOn = 'Until Date';
  bs.toDate = '2025-03-31';
  bs.count = 1;
  bs.periodicity = 'Yearly';
  await bs.initialize();

  const cashRow = bs.reportData.find(
    (row) => row.cells[0]?.value === accounts.cash
  )!;
  t.ok(cashRow, 'cash line exists');
  t.equal(cashRow.cells[1].rawValue, 1349.75, 'balance sheet cash balance');
  t.deepEqual(
    cashRow.drillDown,
    {
      reportName: 'GeneralLedger',
      filters: {
        account: accounts.cash,
        fromDate: '2024-04-01',
        toDate: '2025-03-31',
        groupBy: 'account',
        ascending: true,
        showOpening: true,
        referenceType: 'All',
        referenceName: null,
        party: null,
      },
    },
    'drills into the cash ledger for the report period, oldest first'
  );

  t.notOk(
    bs.reportData.some((row) => row.isGroup && row.drillDown),
    'group lines fold instead of drilling down'
  );
  t.notOk(
    bs.reportData.find((row) => row.cells[0]?.value === 'Total Asset (Debit)')
      ?.drillDown,
    'total lines have no ledger'
  );

  const gl = await openLedger(cashRow);
  t.equal(
    ledgerClosing(gl),
    1349.75,
    'ledger closing equals the clicked figure'
  );
  t.ok(
    gl.reportData.some((row) =>
      row.cells.some((cell) => cell.value === 'Opening Balance')
    ),
    'ledger shows the opening balance carried in'
  );

  const voucherRows = gl.reportData.filter((row) => row.document);
  t.equal(voucherRows.length, 2, 'two vouchers in the period');
  const balance = gl.columns.findIndex((c) => c.fieldname === 'balance');
  t.equal(
    voucherRows[0].cells[balance].rawValue,
    1250.5,
    'running balance starts from the opening balance'
  );
  t.ok(
    voucherRows.every(
      (row) => row.document?.schemaName === ModelNameEnum.JournalEntry
    ),
    'ledger lines open their journal entries'
  );
  t.ok(
    await fyo.db.exists(
      ModelNameEnum.JournalEntry,
      voucherRows[0].document!.name
    ),
    'the linked voucher exists'
  );
});

test('Trial Balance account line drills into the same period', async (t) => {
  const tb = new TrialBalance(fyo);
  tb.fromDate = '2024-04-01';
  tb.toDate = '2025-03-31';
  await tb.initialize();

  const incomeRow = tb.reportData.find(
    (row) => row.cells[0]?.value === accounts.income
  )!;
  t.equal(incomeRow?.drillDown?.filters.fromDate, '2024-04-01', 'from date');
  t.equal(
    incomeRow?.drillDown?.filters.showOpening,
    false,
    'income ledger shows the period alone'
  );
  t.equal(
    incomeRow?.drillDown?.filters.toDate,
    tb._dateRanges![1].toDate.minus({ days: 1 }).toISODate(),
    'to date matches the period the trial balance shows'
  );

  const gl = await openLedger(incomeRow);
  const credit = tb.reportData.find(
    (row) => row.cells[0]?.value === accounts.income
  )!.cells[4].rawValue;
  t.equal(credit, 349.75, 'trial balance period credit');
  t.equal(ledgerClosing(gl), -349.75, 'ledger closing is the same credit');
});

closeTestFyo(fyo, __filename);
