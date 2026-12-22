import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import {
  getCurrentFiscalYears,
  getFiscalEndpoints,
} from 'reports/AccountReport';
import { GeneralLedger } from 'reports/GeneralLedger/GeneralLedger';
import { getNetBalances } from 'reports/financials';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { dayStart, localDay } from 'utils/localDay';

/**
 * Datetime columns are stored in UTC. In India midnight of 1 April is
 * stored as the evening of 31 March, and must still count as April.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const accounts = { cash: '', sales: '' };

async function post(date: Date, amount: number) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date,
    accounts: [
      { account: accounts.cash, debit: fyo.pesa(amount), credit: fyo.pesa(0) },
      { account: accounts.sales, debit: fyo.pesa(0), credit: fyo.pesa(amount) },
    ],
  });
  await doc.sync();
  await doc.submit();
}

test('days in Indian time', (t) => {
  t.equal(new Date().getTimezoneOffset(), -330, 'the test runs in India');
  t.equal(localDay('2026-03-31T18:30:00.000Z'), '2026-04-01');
  t.equal(localDay('2026-03-31T18:29:59.000Z'), '2026-03-31');
  t.equal(localDay('2026-04-01'), '2026-04-01');
  t.equal(localDay(new Date(2026, 3, 1)), '2026-04-01');
  t.equal(localDay(null), '');
  t.equal(dayStart('2026-04-01'), '2026-03-31T18:30:00.000Z');
  t.end();
});

test('an entry of the 1st is in its own month', async (t) => {
  for (const [key, rootType] of [
    ['cash', 'Asset'],
    ['sales', 'Income'],
  ] as const) {
    const [row] = await fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name'],
      filters: { rootType, isGroup: false },
      limit: 1,
    });
    accounts[key] = String(row.name);
  }
  await post(new Date(2026, 2, 31), 7);
  await post(new Date(2026, 3, 1), 100);
  await post(new Date(2026, 3, 30), 20);
  await post(new Date(2026, 4, 1), 3000);

  const [april] = await getNetBalances(fyo, [
    { fromDate: '2026-04-01', toDate: '2026-05-01' },
  ]);
  t.equal(april.get(accounts.cash), 120, 'totals behind P&L');

  const ledger = new GeneralLedger(fyo);
  ledger.fromDate = '2026-04-01';
  ledger.toDate = '2026-04-30';
  await ledger.setReportData();
  t.deepEqual(
    [...new Set(ledger._rawData.map((e) => localDay(e.date)))].sort(),
    ['2026-04-01', '2026-04-30'],
    'the ledger has the first and the last day, and no others'
  );

  const { income } = await fyo.db.getIncomeAndExpenses(
    '2026-03-01',
    '2026-06-01'
  );
  t.deepEqual(
    income.map((r) => [r.yearmonth, r.balance]),
    [
      ['2026-03', 7],
      ['2026-04', 120],
      ['2026-05', 3000],
    ],
    'the graph on Home'
  );

  const onDay = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['date'],
    filters: { date: '2026-04-01' },
  });
  t.equal(onDay.length, 2, 'filter by one day');
  const after = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['date'],
    filters: { date: ['>', '2026-04-30'] },
  });
  t.equal(after.length, 2, 'filter after a day');
});

test('financial year of a date', async (t) => {
  const years = async (date: string) =>
    Object.values(await getCurrentFiscalYears(fyo, DateTime.fromISO(date)));
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);

  await settings.setMultiple({
    fiscalYearStart: new Date(2026, 3, 1),
    fiscalYearEnd: new Date(2027, 2, 31),
  });
  await settings.sync();
  t.deepEqual(await years('2026-12-22'), [2026, 2027]);
  t.deepEqual(await years('2027-01-01'), [2026, 2027], 'January');
  t.deepEqual(await years('2027-03-31'), [2026, 2027], 'last day');
  t.deepEqual(await years('2027-04-01'), [2027, 2028], 'first day');
  t.deepEqual(await getFiscalEndpoints(2027, 2026, fyo), {
    fromDate: '2026-04-01',
    toDate: '2027-03-31',
  });

  await settings.setMultiple({
    fiscalYearStart: new Date(2026, 0, 1),
    fiscalYearEnd: new Date(2026, 11, 31),
  });
  await settings.sync();
  t.deepEqual(await years('2026-06-01'), [2026, 2026], 'calendar year');
});

closeTestFyo(fyo, __filename);
