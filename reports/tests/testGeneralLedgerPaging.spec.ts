import { ModelNameEnum } from 'models/types';
import { GeneralLedger } from 'reports/GeneralLedger/GeneralLedger';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('General Ledger carries exact balances and filter totals between pages', async (t) => {
  const [a, b] = await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: ['name'],
    filters: { isGroup: false },
    limit: 2,
  });
  const amounts = [
    [a.name, '-0.10000000001', '0', false],
    [b.name, '0', '0.02000000001', false],
    [a.name, '0', '0', false],
    [a.name, '0.20', '0', false],
    [a.name, '99', '0', true],
  ] as const;
  for (const [i, [account, debit, credit, reverted]] of amounts.entries()) {
    await fyo.db.insert(ModelNameEnum.AccountingLedgerEntry, {
      name: String(i + 1),
      account,
      debit: fyo.pesa(debit),
      credit: fyo.pesa(credit),
      date: new Date('2024-09-12T11:00:00Z'),
      createdBy: 'Administrator',
      modifiedBy: 'Administrator',
      modified: new Date('2024-09-12T12:00:00Z'),
      created: new Date('2024-09-12T12:00:00Z'),
      referenceType: ModelNameEnum.JournalEntry,
      referenceName: 'JE-' + i,
      reverted,
    });
  }
  const gl = new GeneralLedger(fyo);
  gl.ascending = true;
  gl.fromDate = '2024-01-01';
  gl.toDate = '2025-01-01';
  await gl.initialize();
  const closing = () =>
    gl.reportData
      .at(-1)!
      .cells.slice(3, 6)
      .map((c) => c.rawValue);
  const unpaged = closing();
  t.deepEqual(
    unpaged,
    [0.30000000001, 0.02000000001, 0.28],
    'all rows exact, including absolute negative amounts'
  );

  gl.pageSize = 2;
  await gl.setReportData();
  t.equal(gl._rawData.length, 2, 'only the requested detail rows are fetched');
  t.deepEqual(closing(), unpaged, 'first page shows whole-filter totals');
  const previousBalance = gl._rawData.at(-1)!.balance;
  t.equal(previousBalance, 0.08, 'running balance spans references');

  gl.page = 2;
  await gl.setReportData();
  t.equal(gl._rawData[0].name, 3, 'stable tie break for identical timestamps');
  t.equal(
    gl._rawData[0].balance,
    previousBalance,
    'zero movement carries last balance into first row on page two'
  );
  t.deepEqual(closing(), unpaged, 'last page shows whole-filter totals');

  gl.groupBy = 'account';
  await gl.setReportData();
  t.equal(
    gl._rawData[0].balance,
    0.10000000001,
    'group carries only earlier entries for the same account'
  );
  const total = gl.reportData.find((row) => row.cells[1].rawValue === 'Total')!;
  t.equal(
    total.cells[3].rawValue,
    0.30000000001,
    'group total includes other pages'
  );
  gl.account = a.name;
  await gl.setReportData('account');
  t.equal(gl.page, 1, 'filter change resets paging');
  t.deepEqual(
    closing(),
    [0.30000000001, 0, 0.30000000001],
    'filter applies to totals'
  );
});

closeTestFyo(fyo, __filename);
