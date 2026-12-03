import { ModelNameEnum } from 'models/types';
import { BalanceSheet } from 'reports/BalanceSheet/BalanceSheet';
import { GeneralLedger } from 'reports/GeneralLedger/GeneralLedger';
import { ProfitAndLoss } from 'reports/ProfitAndLoss/ProfitAndLoss';
import { TrialBalance } from 'reports/TrialBalance/TrialBalance';
import { DateRange } from 'reports/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { unitsFromDecimal, unitsToNumber } from 'utils/exactMoney';

/**
 * Reports must add money exactly. Amounts here are chosen so that float
 * addition drifts (0.1 x 30, thirds) and some fall before the report period.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const accounts = { cash: '', income: '', expense: '', capital: '' };

type Line = [account: keyof typeof accounts, debit: string, credit: string];
const entries: { date: string; lines: Line[] }[] = [
  // before the report period: opening balances
  {
    date: '2023-06-15',
    lines: [
      ['cash', '1000.10', '0'],
      ['capital', '0', '1000.10'],
    ],
  },
  // in the period: many small amounts that drift as floats
  ...Array.from({ length: 30 }, (_, i) => ({
    date: `2024-05-${String((i % 27) + 1).padStart(2, '0')}`,
    lines: [
      ['cash', '0.10', '0'],
      ['income', '0', '0.10'],
    ] as Line[],
  })),
  {
    date: '2024-06-10',
    lines: [
      ['expense', '33.33', '0'],
      ['expense', '0.333333', '0'],
      ['cash', '0', '33.663333'],
    ],
  },
  {
    date: '2024-07-20',
    lines: [
      ['cash', '1234567.89', '0'],
      ['income', '0', '1234567.89'],
    ],
  },
];

test('pick accounts from the chart of accounts', async (t) => {
  const pick = async (filters: Record<string, string | boolean>) => {
    const rows = await fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name'],
      filters: { ...filters, isGroup: false },
      limit: 1,
    });
    return rows[0]?.name as string;
  };

  accounts.cash = await pick({ accountType: 'Cash' });
  accounts.income = await pick({ rootType: 'Income' });
  accounts.expense = await pick({ rootType: 'Expense' });
  accounts.capital =
    (await pick({ rootType: 'Equity' })) ??
    (await pick({ rootType: 'Liability' }));

  for (const [key, name] of Object.entries(accounts)) {
    t.ok(name, `${key} account: ${name}`);
  }
});

test('post journal entries', async (t) => {
  for (const { date, lines } of entries) {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
      entryType: 'Journal Entry',
      date,
      accounts: lines.map(([account, debit, credit]) => ({
        account: accounts[account],
        debit: fyo.pesa(debit),
        credit: fyo.pesa(credit),
      })),
    });
    await doc.sync();
    await doc.submit();
  }

  const count = await fyo.db.count(ModelNameEnum.JournalEntry);
  t.equal(count, entries.length, 'all journal entries posted');
});

/**
 * Expected totals per account and date range, from the raw stored strings,
 * using the same half-open string comparison as the report filters.
 */
async function expectedTotals(ranges: DateRange[]) {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'date', 'debit', 'credit'],
    filters: { reverted: false },
  })) as { account: string; date: string; debit: string; credit: string }[];

  const totals = new Map<string, { debit: bigint; credit: bigint }>();
  for (const row of rows) {
    const index = ranges.findIndex(
      (r) =>
        row.date >= r.fromDate.toISODate() && row.date < r.toDate.toISODate()
    );
    if (index === -1) {
      continue;
    }

    const key = `${row.account}|${index}`;
    const total = totals.get(key) ?? { debit: 0n, credit: 0n };
    total.debit += unitsFromDecimal(row.debit);
    total.credit += unitsFromDecimal(row.credit);
    totals.set(key, total);
  }

  return totals;
}

test('trial balance totals are exact and balance', async (t) => {
  const tb = new TrialBalance(fyo);
  tb.fromDate = '2024-04-01';
  tb.toDate = '2025-03-31';
  await tb.initialize();

  const ranges = tb._dateRanges!;
  const grouped = await tb._getGroupedByDateRanges();
  const expected = await expectedTotals(ranges);

  let checked = 0;
  for (const [key, total] of expected) {
    const [account, index] = key.split('|');
    const actual = grouped.get(account)?.get(ranges[Number(index)]);
    t.equal(actual?.debit, total.debit, `${key} debit`);
    t.equal(actual?.credit, total.credit, `${key} credit`);
    checked += 1;
  }
  t.ok(checked >= 5, `checked ${checked} account-range totals`);

  let debit = 0n;
  let credit = 0n;
  for (const valueMap of grouped.values()) {
    for (const value of valueMap.values()) {
      debit += value.debit;
      credit += value.credit;
    }
  }
  t.equal(debit, credit, 'total debit equals total credit exactly');

  const income = grouped.get(accounts.income)?.get(ranges[1]);
  t.equal(
    income?.credit,
    unitsFromDecimal('1234570.89'),
    'income in period is exactly 30 x 0.10 + 1234567.89'
  );

  const opening = grouped.get(accounts.cash)?.get(ranges[0]);
  t.equal(opening?.debit, unitsFromDecimal('1000.10'), 'cash opening debit');
  t.ok(tb.reportData.length > 0, 'report rows built');
});

test('profit and loss total profit is exact', async (t) => {
  const pl = new ProfitAndLoss(fyo);
  pl.basedOn = 'Until Date';
  pl.toDate = '2025-03-31';
  pl.count = 1;
  pl.periodicity = 'Yearly';
  await pl.initialize();

  const profitRow = pl.reportData.find(
    (row) => row.cells[0]?.value === 'Total Profit'
  );
  t.ok(profitRow, 'total profit row exists');

  const expected = unitsToNumber(
    unitsFromDecimal('1234570.89') - unitsFromDecimal('33.663333')
  );
  t.equal(profitRow?.cells[1]?.rawValue, expected, 'total profit');
});

test('balance sheet builds with exact totals', async (t) => {
  const bs = new BalanceSheet(fyo);
  bs.basedOn = 'Until Date';
  bs.toDate = '2025-03-31';
  bs.count = 1;
  bs.periodicity = 'Yearly';
  await bs.initialize();

  const assetRow = bs.reportData.find(
    (row) => row.cells[0]?.value === 'Total Asset (Debit)'
  );
  t.ok(assetRow, 'total asset row exists');

  // cash balance as at the date, opening included:
  // 1000.10 + 30 x 0.10 - 33.663333 + 1234567.89
  const expected = unitsToNumber(
    unitsFromDecimal('1000.10') +
      unitsFromDecimal('3') -
      unitsFromDecimal('33.663333') +
      unitsFromDecimal('1234567.89')
  );
  t.equal(assetRow?.cells[1]?.rawValue, expected, 'total asset');

  // capital 1000.10 plus unclosed profit balances the assets
  const equityRow = bs.reportData.find(
    (row) => row.cells[0]?.value === 'Total Equity (Credit)'
  );
  const liabilityRow = bs.reportData.find(
    (row) => row.cells[0]?.value === 'Total Liability (Credit)'
  );
  const liabilities = (liabilityRow?.cells[1]?.rawValue as number) ?? 0;
  t.equal(
    (equityRow?.cells[1]?.rawValue as number) + liabilities,
    expected,
    'assets equal liabilities plus equity'
  );
});

test('account report cells follow the column dates', async (t) => {
  for (const Report of [BalanceSheet, ProfitAndLoss]) {
    const report = new Report(fyo);
    report.basedOn = 'Until Date';
    report.toDate = '2024-08-31';
    report.count = 4;
    report.periodicity = 'Monthly';
    await report.initialize();

    // columns run newest first: Aug, Jul, Jun, May 2024
    const labels = report.columns.slice(1).map((c) => c.label);
    t.equal(labels.length, 4, `${Report.name}: four date columns`);

    const row =
      Report === BalanceSheet
        ? report.reportData.find(
            (r) => r.cells[0]?.value === 'Total Asset (Debit)'
          )
        : report.reportData.find((r) => r.cells[0]?.value === 'Total Profit');
    const leaf = report.reportData.find(
      (r) => r.cells[0]?.value === accounts.income
    );
    const values = row!.cells.slice(1).map((c) => c.rawValue as number);

    if (Report === BalanceSheet) {
      // cumulative: never shrinks going back except for June's expense
      t.ok(values[0] > values[2], 'August balance above June');
      t.ok(values[0] - values[1] < 0.01, 'nothing posted in August');
    } else {
      const income = leaf!.cells.slice(1).map((c) => c.rawValue as number);
      t.equal(income[0], 0, 'no income in August');
      t.equal(income[1], 1234567.89, 'July income in the July column');
      t.equal(values[1], 1234567.89, 'July profit in the July column');
    }
  }
});

test('general ledger running balance is exact', async (t) => {
  const gl = new GeneralLedger(fyo);
  gl.fromDate = '2024-04-01';
  gl.toDate = '2025-03-31';
  gl.account = accounts.income;
  gl.groupBy = 'none';
  await gl.initialize();

  const closing = gl.reportData.at(-1)!;
  const credit = closing.cells.find((c) => c.rawValue === 1234570.89);
  t.ok(credit, 'closing credit is exactly 1234570.89');
});

closeTestFyo(fyo, __filename);
