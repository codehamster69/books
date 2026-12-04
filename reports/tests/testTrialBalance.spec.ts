import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { TrialBalance, splitBalance } from 'reports/TrialBalance/TrialBalance';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const accounts = { cash: '', sales: '' };

async function post(
  date: string,
  amount: string,
  debit: string,
  credit: string
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date: DateTime.fromISO(date).toJSDate(),
    accounts: [
      { account: debit, debit: fyo.pesa(amount), credit: fyo.pesa(0) },
      { account: credit, debit: fyo.pesa(0), credit: fyo.pesa(amount) },
    ],
  });
  await doc.sync();
  await doc.submit();
}

test('splitBalance puts a net balance on one side', (t) => {
  t.deepEqual(splitBalance(50n), [50n, 0n]);
  t.deepEqual(splitBalance(-50n), [0n, 50n]);
  t.deepEqual(splitBalance(0n), [0n, 0n]);
  t.end();
});

test('post entries before, on the first and on the last day', async (t) => {
  const pick = async (rootType: string) =>
    (
      await fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['name'],
        filters: { rootType, isGroup: false },
        limit: 1,
      })
    )[0]?.name as string;
  accounts.cash = await pick('Asset');
  accounts.sales = await pick('Income');

  // Opening: cash in 1000, out 300 -> opening Dr 700
  await post('2024-03-10', '1000', accounts.cash, accounts.sales);
  await post('2024-03-20', '300', accounts.sales, accounts.cash);
  // Period: in 200 on the first day, out 50 on the last day
  await post('2024-04-01', '200', accounts.cash, accounts.sales);
  await post('2025-03-31', '50', accounts.sales, accounts.cash);
  // After the period: must not show
  await post('2025-04-01', '999', accounts.cash, accounts.sales);
  t.pass();
});

test('opening and closing are net balances; the last day is included', async (t) => {
  const tb = new TrialBalance(fyo);
  tb.fromDate = '2024-04-01';
  tb.toDate = '2025-03-31';
  await tb.initialize();
  await tb.setReportData();

  const row = tb.reportData.find((r) => r.cells[0].rawValue === accounts.cash);
  t.ok(row, 'cash row');
  const values = row!.cells.slice(1).map((c) => c.rawValue);
  t.deepEqual(
    values,
    [700, 0, 200, 50, 850, 0],
    'opening Dr, period Dr/Cr, closing Dr'
  );

  // Totals of leaf rows balance: Dr = Cr for opening, period and closing
  const leaves = tb.reportData.filter((r) => !r.isGroup && !r.isEmpty);
  for (let c = 1; c <= 6; c += 2) {
    const dr = leaves.reduce((s, r) => s + Number(r.cells[c].rawValue ?? 0), 0);
    const cr = leaves.reduce(
      (s, r) => s + Number(r.cells[c + 1].rawValue ?? 0),
      0
    );
    t.equal(
      Math.round(dr * 100),
      Math.round(cr * 100),
      `columns ${c} and ${c + 1} balance`
    );
  }
  t.end();
});

closeTestFyo(fyo, __filename);
