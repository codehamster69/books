import { ModelNameEnum } from 'models/types';
import { FundsFlowReport, getFundsFlow } from 'reports/FundsFlow/FundsFlow';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

/**
 * Funds Flow on hand-made books: capital and a building before the period;
 * in it a loan raised, equipment bought, income, expenses, depreciation,
 * a deposit paid and GST collected. Sources must equal applications plus
 * the increase in working capital.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const period = { fromDate: '2024-04-01', toDate: '2025-03-31' };

async function journal(
  date: string,
  debit: string,
  credit: string,
  amount: number
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date,
    accounts: [
      { account: debit, debit: fyo.pesa(amount), credit: fyo.pesa(0) },
      { account: credit, debit: fyo.pesa(0), credit: fyo.pesa(amount) },
    ],
  });
  await doc.sync();
  await doc.submit();
}

test('post vouchers', async (t) => {
  await journal('2023-05-01', 'Cash', 'Shareholders Funds', 100000);
  await journal('2023-06-01', 'Buildings', 'Cash', 30000);

  await journal('2024-04-10', 'Cash', 'Secured Loans', 50000);
  await journal('2024-05-01', 'Office Equipments', 'Cash', 20000);
  await journal('2024-06-01', 'Cash', 'Service', 8000);
  await journal('2024-07-01', 'Salary', 'Cash', 3000);
  await journal(
    '2025-03-31',
    'Depreciation',
    'Accumulated Depreciations',
    1000
  );
  await journal('2024-08-01', 'Earnest Money', 'Cash', 6000);
  await journal('2024-09-01', 'Cash', 'CGST', 1800);
  // After the period: must not count.
  await journal('2025-04-02', 'Cash', 'Secured Loans', 999);
  t.pass();
});

test('sources, applications and working capital', async (t) => {
  const flow = await getFundsFlow(fyo, period);

  t.equal(flow.netProfit, 4000, 'net profit: 8000 - 3000 - 1000');
  t.deepEqual(
    flow.sources,
    [
      {
        group: 'Loans (Liabilities)',
        opening: 0,
        closing: 50000,
        amount: 50000,
      },
    ],
    'loan raised is a source'
  );
  t.deepEqual(
    flow.applications,
    [{ group: 'Fixed Assets', opening: 30000, closing: 49000, amount: 19000 }],
    'equipment bought, less depreciation, is an application'
  );
  t.notOk(
    [...flow.sources, ...flow.applications].some(
      (line) => line.group === 'Capital Account'
    ),
    'unchanged capital does not appear'
  );

  t.equal(flow.openingWorkingCapital, 70000, 'opening working capital');
  t.equal(flow.closingWorkingCapital, 105000, 'closing working capital');
  t.equal(flow.workingCapitalChange, 35000, 'increase in working capital');
  const cash = flow.workingCapital.find(
    (line) => line.group === 'Cash In Hand'
  );
  t.deepEqual(
    cash && [cash.opening, cash.closing, cash.change],
    [70000, 100800, 30800],
    'cash line'
  );
  const taxes = flow.workingCapital.find(
    (line) => line.group === 'Duties and Taxes'
  );
  t.deepEqual(
    taxes && [taxes.isAsset, taxes.closing, taxes.change],
    [false, 1800, -1800],
    'GST owed lowers working capital'
  );

  t.equal(flow.totalSources, 54000, 'sources: profit 4000 + loan 50000');
  t.equal(
    flow.totalSources,
    flow.totalApplications + flow.workingCapitalChange,
    'sources = applications + increase in working capital'
  );
});

test('a loss is an application', async (t) => {
  const flow = await getFundsFlow(fyo, {
    fromDate: '2024-07-01',
    toDate: '2024-07-31',
  });
  t.equal(flow.netProfit, -3000, 'July has only the salary');
  t.equal(flow.totalApplications, 3000, 'loss applied');
  t.equal(flow.workingCapitalChange, -3000, 'working capital fell by the loss');
  t.equal(
    flow.totalSources,
    flow.totalApplications + flow.workingCapitalChange,
    'still balances'
  );
});

test('report rows balance both sides', async (t) => {
  const report = new FundsFlowReport(fyo);
  report.fromDate = period.fromDate;
  report.toDate = period.toDate;
  await report.setReportData();
  const totals = report.reportData
    .filter((row) => row.cells[0].value === 'Total')
    .map((row) => row.cells[3].rawValue);
  t.deepEqual(totals, [54000, 54000], 'both totals 54,000');
  t.ok(
    report.reportData.some(
      (row) =>
        row.cells[0].value === 'Increase in Working Capital' &&
        row.cells[3].rawValue === 35000
    ),
    'increase in working capital shown under applications'
  );
});

closeTestFyo(fyo, __filename);
