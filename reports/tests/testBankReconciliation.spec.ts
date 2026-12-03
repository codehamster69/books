import { Fyo } from 'fyo';
import { DocValueMap } from 'fyo/core/types';
import { BankStatement } from 'models/baseModels/BankStatement/BankStatement';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import {
  BankReconciliation,
  getBankReconciliation,
} from 'reports/BankReconciliation/BankReconciliation';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { unitsFromDecimal, unitsToDecimal } from 'utils/exactMoney';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const bank = 'Test Bank of Scriptia';
const customer = 'Acme Traders';
const supplier = 'Sharma Supplies';
const d = (value: string) => unitsToDecimal(unitsFromDecimal(value));

async function payment(
  f: Fyo,
  paymentType: 'Receive' | 'Pay',
  party: string,
  date: string,
  amount: string,
  referenceId: string,
  extra: DocValueMap = {}
) {
  const doc = f.doc.getNewDoc(ModelNameEnum.Payment, {
    party,
    paymentType,
    paymentMethod: 'Bank',
    date: new Date(`${date}T00:00:00`),
    amount: f.pesa(amount),
    referenceId,
    for: [],
    ...extra,
  }) as Payment;
  await doc.sync();
  await doc.set(paymentType === 'Receive' ? 'paymentAccount' : 'account', bank);
  await doc.sync();
  await doc.submit();
  return doc;
}

function statement(lines: DocValueMap[], account = bank) {
  return fyo.doc.getNewDoc(ModelNameEnum.BankStatement, {
    account,
    fromDate: new Date('2024-04-01T00:00:00'),
    toDate: new Date('2024-04-30T00:00:00'),
    lines,
  }) as BankStatement;
}

const names: Record<string, string> = {};

async function rejects(
  t: test.Test,
  promise: Promise<unknown>,
  pattern: RegExp
) {
  try {
    await promise;
    t.fail(`expected an error matching ${String(pattern)}`);
  } catch (error) {
    t.match(String(error), pattern);
  }
}

test('setup parties and bank payments', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: customer, role: 'Customer' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: supplier, role: 'Supplier' })
    .sync();

  names.receipt = (
    await payment(
      fyo,
      'Receive',
      customer,
      '2024-04-01',
      '10000',
      'N0912400999'
    )
  ).name!;
  names.cheque = (
    await payment(fyo, 'Pay', supplier, '2024-04-02', '2500.50', '123')
  ).name!;
  names.uncleared = (
    await payment(fyo, 'Pay', supplier, '2024-04-03', '999', '124')
  ).name!;
  const cancelled = await payment(
    fyo,
    'Pay',
    supplier,
    '2024-04-04',
    '300',
    '125'
  );
  await cancelled.cancel();
  names.cancelled = cancelled.name!;

  const entries = await fyo.db.getBankBookEntries({
    account: bank,
    toDate: '2024-04-30',
  });
  t.deepEqual(
    entries.map(({ referenceName, amount, reference, party, date }) => [
      referenceName,
      amount,
      reference,
      party,
      date,
    ]),
    [
      [names.receipt, d('10000'), 'N0912400999', customer, '2024-04-01'],
      [names.cheque, d('-2500.50'), '123', supplier, '2024-04-02'],
      [names.uncleared, d('-999'), '124', supplier, '2024-04-03'],
    ],
    'one signed row per live voucher; the cancelled payment is left out'
  );
});

test('a statement suggests matches and clears the vouchers it matches', async (t) => {
  const doc = statement([
    {
      date: new Date('2024-04-01T00:00:00'),
      description: 'NEFT CR N0912400999 ACME TRADERS',
      amount: fyo.pesa('10000'),
      balance: fyo.pesa('10000'),
    },
    {
      date: new Date('2024-04-03T00:00:00'),
      description: 'BANK CHARGES',
      amount: fyo.pesa('-0.10'),
      balance: fyo.pesa('9999.90'),
    },
    {
      date: new Date('2024-04-05T00:00:00'),
      description: 'CHQ PAID SHARMA',
      reference: '000123',
      amount: fyo.pesa('-2500.50'),
      balance: fyo.pesa('7499.40'),
    },
  ]);
  t.equal(await doc.suggestMatches(), 2);
  t.deepEqual(
    doc.lines!.map(({ matchedName }) => matchedName ?? null),
    [names.receipt, null, names.cheque]
  );
  await doc.sync();
  names.statement = doc.name!;

  const entries = await fyo.db.getBankBookEntries({
    account: bank,
    toDate: '2024-04-30',
  });
  t.deepEqual(
    entries.map(({ referenceName, clearedOn }) => [referenceName, clearedOn]),
    [
      [names.receipt, '2024-04-01'],
      [names.cheque, '2024-04-05'],
      [names.uncleared, undefined],
    ]
  );

  const again = statement([
    {
      date: new Date('2024-04-05T00:00:00'),
      amount: fyo.pesa('-2500.50'),
    },
  ]);
  t.equal(await again.suggestMatches(), 0, 'cleared vouchers are not offered');
});

test('matches are checked before a statement is saved', async (t) => {
  const duplicate = statement([
    {
      date: new Date('2024-04-05T00:00:00'),
      amount: fyo.pesa('-2500.50'),
      matchedType: 'Payment',
      matchedName: names.cheque,
    },
  ]);
  await rejects(t, duplicate.sync(), /already matched in bank statement/);

  const wrongAmount = statement([
    {
      date: new Date('2024-04-05T00:00:00'),
      amount: fyo.pesa('-999.01'),
      matchedType: 'Payment',
      matchedName: names.uncleared,
    },
  ]);
  await rejects(t, wrongAmount.sync(), /amount differs/);

  const cancelled = statement([
    {
      date: new Date('2024-04-05T00:00:00'),
      amount: fyo.pesa('-300'),
      matchedType: 'Payment',
      matchedName: names.cancelled,
    },
  ]);
  await rejects(t, cancelled.sync(), /not a posted entry/);

  const twice = statement([
    {
      date: new Date('2024-04-05T00:00:00'),
      amount: fyo.pesa('-999'),
      matchedType: 'Payment',
      matchedName: names.uncleared,
    },
    {
      date: new Date('2024-04-06T00:00:00'),
      amount: fyo.pesa('-999'),
      matchedType: 'Payment',
      matchedName: names.uncleared,
    },
  ]);
  await rejects(t, twice.sync(), /more than one transaction/);

  await rejects(
    t,
    statement([{ date: new Date(), amount: fyo.pesa(1) }], 'Cash').sync(),
    /not a bank account/
  );
  await rejects(
    t,
    statement([{ date: new Date(), amount: fyo.pesa(0) }]).sync(),
    /non-zero amount/
  );
});

test('the reconciliation explains the gap between books and bank', async (t) => {
  const summary = await getBankReconciliation(fyo, bank, '2024-04-30');
  t.equal(summary.bookBalance, d('6500.50'));
  t.deepEqual(
    summary.unclearedPayments.map(({ referenceName }) => referenceName),
    [names.uncleared]
  );
  t.deepEqual(summary.unclearedDeposits, []);
  t.equal(summary.expectedBankBalance, d('7499.50'));
  t.equal(summary.statementBalance, d('7499.40'));
  t.equal(summary.statementBalanceDate, '2024-04-05');
  t.deepEqual(
    summary.unmatchedLines.map(({ description, amount }) => [
      description,
      amount,
    ]),
    [['BANK CHARGES', d('-0.10')]],
    'the bank charge explains the 0.10 difference'
  );

  const early = await getBankReconciliation(fyo, bank, '2024-04-02');
  t.equal(early.bookBalance, d('7499.50'));
  t.deepEqual(
    early.unclearedPayments.map(({ referenceName }) => referenceName),
    [names.cheque],
    'a cheque cleared after the date is still uncleared on that date'
  );
  t.equal(early.expectedBankBalance, d('10000'));
  t.equal(early.statementBalance, d('10000'));

  const report = new BankReconciliation(fyo);
  report.account = bank;
  report.asOfDate = '2024-04-30';
  await report.setReportData();
  const labels = report.reportData.map(({ cells }) => cells[1].rawValue);
  t.ok(labels.includes('Difference'));
  const difference = report.reportData.find(
    ({ cells }) => cells[1].rawValue === 'Difference'
  );
  t.equal(difference?.cells[3].rawValue, d('-0.10'));
});

test('a clearance date typed on a payment counts as cleared', async (t) => {
  const doc = await payment(fyo, 'Pay', supplier, '2024-04-10', '50', '126', {
    clearanceDate: new Date('2024-04-12T00:00:00'),
  });
  const summary = await getBankReconciliation(fyo, bank, '2024-04-30');
  t.notOk(
    summary.unclearedPayments.some(
      ({ referenceName }) => referenceName === doc.name
    )
  );
});

closeTestFyo(fyo, __filename);
