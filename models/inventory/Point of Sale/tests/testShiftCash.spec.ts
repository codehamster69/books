import { ModelNameEnum } from 'models/types';
import { BalanceSheet } from 'reports/BalanceSheet/BalanceSheet';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  ensureCounterCashAccount,
  getMainCashAccount,
  postShiftClosing,
  postShiftOpening,
} from '../shiftCash';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

async function balance(account: string) {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['debit', 'credit'],
    filters: { account },
  })) as { debit: string; credit: string }[];
  return rows.reduce((sum, r) => sum + Number(r.debit) - Number(r.credit), 0);
}

test('the counter gets a cash ledger of its own', async (t) => {
  await fyo.singles.POSSettings!.setAndSync({
    cashAccount: 'Cash In Hand',
    writeOffAccount: 'Write Off',
    defaultAccount: 'Debtors',
  });
  t.ok(
    await fyo.getValue(
      ModelNameEnum.Account,
      fyo.singles.POSSettings!.cashAccount!,
      'isGroup'
    ),
    'starts out as a group'
  );
  await ensureCounterCashAccount(fyo);
  const till = fyo.singles.POSSettings!.cashAccount!;
  t.equal(till, 'Counter Cash');
  t.notOk(await fyo.getValue(ModelNameEnum.Account, till, 'isGroup'));
  t.equal(await getMainCashAccount(fyo), 'Cash');

  await ensureCounterCashAccount(fyo);
  t.equal(fyo.singles.POSSettings!.cashAccount, till, 'only once');
});

test('closing with cash short books a loss, extra cash a gain', async (t) => {
  const cash = await balance('Cash');

  // 500 float, no sales, 481 counted
  await postShiftOpening(fyo, fyo.pesa(500));
  t.equal(await balance('Counter Cash'), 500);
  t.equal(await balance('Cash'), cash - 500);
  await postShiftClosing(fyo, fyo.pesa(500), fyo.pesa(481));
  t.equal(await balance('Counter Cash'), 0, 'counter is empty');
  t.equal(await balance('Cash'), cash - 19, 'cash is what was counted');
  t.equal(await balance('Write Off'), 19, 'the rest is a loss');

  await postShiftOpening(fyo, fyo.pesa(100));
  await postShiftClosing(fyo, fyo.pesa(100), fyo.pesa(130));
  t.equal(await balance('Counter Cash'), 0);
  t.equal(await balance('Cash'), cash + 11);
  t.equal(await balance('Write Off'), -11, 'extra cash is a gain');

  await postShiftClosing(fyo, fyo.pesa(0), fyo.pesa(0));
  t.equal(await balance('Cash'), cash + 11, 'nothing to post');
});

test('entries made on a group still balance', async (t) => {
  await fyo.singles.POSSettings!.setAndSync('cashAccount', 'Cash In Hand');
  await postShiftOpening(fyo, fyo.pesa(250));

  const report = new BalanceSheet(fyo);
  await report.initialize();
  await report.setReportData();
  const amount = (name: string) =>
    report.reportData.find((r) => r.cells[0].rawValue === name)?.cells[1]
      .rawValue as number;
  t.equal(amount('Cash In Hand'), 11, 'the group includes its ledgers');
  t.equal(amount('Total Asset (Debit)'), 11);
  t.equal(amount('Total Equity (Credit)'), 11, 'both sides match');
});

closeTestFyo(fyo, __filename);
