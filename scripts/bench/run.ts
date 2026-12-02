import { createHash } from 'crypto';
import { access } from 'fs/promises';
import { performance } from 'perf_hooks';
import { BalanceSheet } from 'reports/BalanceSheet/BalanceSheet';
import { GeneralLedger } from 'reports/GeneralLedger/GeneralLedger';
import { getGstrJsonData } from 'reports/GoodsAndServiceTax/gstExporter';
import { GSTR1 } from 'reports/GoodsAndServiceTax/GSTR1';
import { ProfitAndLoss } from 'reports/ProfitAndLoss/ProfitAndLoss';
import { Report } from 'reports/Report';
import { TrialBalance } from 'reports/TrialBalance/TrialBalance';
import { initializeInstance } from 'src/utils/initialization';
import { getTestFyo } from 'tests/helpers';

async function run(dbPath?: string) {
  if (!dbPath) {
    throw new Error(
      'Usage: scripts/runner.sh scripts/bench/run.ts <seeded-db>'
    );
  }
  await access(dbPath);
  const fyo = getTestFyo();
  const results: { workload: string; ms: number; result: string }[] = [];
  async function time(name: string, measure: () => Promise<string>) {
    const start = performance.now();
    let result: string;
    try {
      result = await measure();
    } catch (error) {
      result = String(error);
      process.exitCode = 1;
    }
    results.push({
      workload: name,
      ms: Math.round(performance.now() - start),
      result,
    });
  }

  async function report(name: string, instance: Report) {
    await time(name, async () => {
      await instance.initialize();
      return `${instance.reportData.length} display rows`;
    });
  }

  const fromDate = '2024-04-01';
  const toDate = '2025-03-31';
  try {
    await initializeInstance(dbPath, false, 'in', fyo);
    const trial = new TrialBalance(fyo);
    trial.fromDate = fromDate;
    trial.toDate = toDate;
    await report('Trial Balance', trial);
    for (const statement of [new ProfitAndLoss(fyo), new BalanceSheet(fyo)]) {
      statement.toDate = toDate;
      statement.count = 12;
      await report(statement.title, statement);
    }
    for (const account of [undefined, 'Debtors']) {
      const gl = new GeneralLedger(fyo);
      gl.fromDate = fromDate;
      gl.toDate = toDate;
      gl.account = account;
      await report(`General Ledger (${account ?? 'all accounts'})`, gl);
    }
    const gst = new GSTR1(fyo);
    gst.fromDate = '2025-01-01';
    gst.toDate = toDate;
    await report('GSTR-1 (3 months, B2B)', gst);

    await time('GSTR-1 JSON export', async () => {
      const json = await getGstrJsonData(gst);
      return createHash('sha256').update(json).digest('hex').slice(0, 16);
    });

    const db = fyo.db;
    await time('Dashboard cash flow', async () => {
      const series = await db.getCashflow(fromDate, toDate);
      const accounts = await db.getAllRaw('Account', {
        filters: { accountType: ['in', ['Cash', 'Bank']] },
      });
      await db.count('AccountingLedgerEntry', {
        filters: { account: ['in', accounts.map((a) => a.name as string)] },
      });
      return `${series.length} months`;
    });
    await time('Dashboard income and expenses', async () => {
      const { income, expense } = await db.getIncomeAndExpenses(
        fromDate,
        toDate
      );
      return `${income.length} income, ${expense.length} expense months`;
    });
    await time('Dashboard top expenses', async () => {
      const rows = await db.getTopExpenses(fromDate, toDate);
      return `${rows.length} accounts`;
    });
    for (const schema of ['SalesInvoice', 'PurchaseInvoice']) {
      await time(`Dashboard unpaid ${schema}`, async () => {
        await db.getTotalOutstanding(schema, fromDate, toDate);
        const amounts = await db.getAllRaw(schema, {
          fields: ['outstandingAmount'],
          filters: {
            submitted: true,
            cancelled: false,
            date: ['>=', fromDate, '<=', toDate],
          },
        });
        return `${amounts.length} invoices`;
      });
    }
    // eslint-disable-next-line no-console
    console.table(results);
  } finally {
    await fyo.close();
  }
}

run(process.argv[2]).catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`);
  process.exitCode = 1;
});
