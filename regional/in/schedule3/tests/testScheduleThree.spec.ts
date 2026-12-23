/**
 * A private company's two years, worked by hand.
 *
 * Previous year: capital 5,00,000 and a term loan 2,00,000 into the bank,
 * computers 1,00,000 (depreciation 10,000), sales 1,00,000 to Old Customer
 * and rent 20,000 paid from the bank. Profit 70,000.
 *
 * Current year: purchases on credit of 30,000 from an MSME and 45,000 from
 * another supplier, both into stock; 50,000 of it sold for 90,000; a customer
 * advance of 15,000; 7,00,000 paid for land from a second bank account, which
 * overdraws it; depreciation 10,000; salary 12,000.
 */
import { ModelNameEnum } from 'models/types';
import { PurchaseInvoice } from 'models/baseModels/PurchaseInvoice/PurchaseInvoice';
import { ageBalance, PAYABLE_BUCKETS } from 'regional/in/schedule3/ageing';
import { AUTOMATIC } from 'regional/in/schedule3/classify';
import { LINES } from 'regional/in/schedule3/lines';
import { roundTo } from 'regional/in/schedule3/rounding';
import {
  getPeriods,
  getProfitTotals,
  getScheduleData,
  Pair,
  ScheduleData,
  sumSections,
} from 'regional/in/schedule3/statement';
import { ScheduleBalanceSheet } from 'reports/ScheduleIII/ScheduleIII';
import accountSchema from 'schemas/regional/in/Account.json';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const YEAR = 2026;

async function account(
  name: string,
  parentAccount: string,
  rootType: string,
  accountType?: string
) {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Account, {
      name,
      parentAccount,
      rootType,
      accountType,
      isGroup: false,
    })
    .sync();
}

async function journal(date: string, lines: [string, number, number][]) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date: new Date(`${date}T12:00:00`),
    accounts: lines.map(([name, debit, credit]) => ({
      account: name,
      debit: fyo.pesa(debit),
      credit: fyo.pesa(credit),
    })),
  });
  await doc.sync();
  await doc.submit();
}

async function party(name: string, role: string, msmeType?: string) {
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, role, msmeType }).sync();
}

async function bill(supplier: string, date: string, rate: number) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    party: supplier,
    date: new Date(`${date}T12:00:00`),
    items: [{ item: 'Service Item', rate: fyo.pesa(rate), quantity: 1 }],
  }) as PurchaseInvoice;
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
}

/** Figures in whole rupees, [current, previous] */
function rupees(data: ScheduleData, pair: Pair) {
  return pair.map((v) => Number(v) / 10 ** data.scale);
}

test('options on the account match the line items', (t) => {
  const keys = LINES.map((l) => l.key)
    .filter((k) => k !== 'tradePayablesOthers')
    .map((k) => (k === 'tradePayablesMsme' ? 'tradePayables' : k));
  t.deepEqual(
    accountSchema.fields[0].options!.map((o) => o.value),
    [AUTOMATIC, ...keys]
  );
  t.end();
});

test('rounding and ageing periods', (t) => {
  t.equal(roundTo(123456700n, 2, 'thousands'), '1234.57');
  t.equal(roundTo(-150000n, 0, 'lakhs'), '-1.50');
  t.equal(roundTo(5n, 3, 'rupees'), '0.01', 'half rounds away from zero');

  // Owed 250 against bills of 100, 100 and 100: the oldest is half paid.
  const amounts = ageBalance(
    250n,
    [
      { due: '2024-01-01', amount: 100n },
      { due: '2026-03-31', amount: 100n },
      { due: '2027-03-31', amount: 100n },
    ],
    '2027-03-31',
    PAYABLE_BUCKETS
  );
  t.deepEqual(amounts, [100n, 0n, 100n, 0n, 50n]);
  t.end();
});

test('two years of a company', async (t) => {
  const [current, previous] = getPeriods(
    fyo.singles.AccountingSettings?.fiscalYearStart as Date,
    YEAR
  );
  t.deepEqual(
    [previous.start, current.end],
    ['2025-04-01', '2027-03-31'],
    'April to March'
  );

  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('enableInventory', true);
  await account('HDFC', 'Bank Accounts', 'Asset', 'Bank');
  await account('ICICI', 'Bank Accounts', 'Asset', 'Bank');
  await account('Share Capital', 'Capital Account', 'Liability');
  await account('Land', 'Fixed Assets', 'Asset', 'Fixed Asset');
  await account('Odd Account', 'Current Assets', 'Asset');
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Service Item',
      rate: 1,
      unit: 'Unit',
      expenseAccount: 'Stock In Hand',
    })
    .sync();
  await party('Old Customer', 'Customer');
  await party('Advance Customer', 'Customer');
  await party('Micro Supplier', 'Supplier', 'Micro');
  await party('Big Supplier', 'Supplier');

  await journal('2025-04-01', [
    ['HDFC', 700000, 0],
    ['Share Capital', 0, 500000],
    ['Secured Loans', 0, 200000],
  ]);
  await journal('2025-05-01', [
    ['Electronic Equipments', 100000, 0],
    ['HDFC', 0, 100000],
  ]);
  await journal('2025-06-01', [
    ['Debtors', 100000, 0],
    ['Sales', 0, 100000],
  ]);
  await journal('2025-07-01', [
    ['Office Rent', 20000, 0],
    ['HDFC', 0, 20000],
  ]);
  await journal('2026-03-31', [
    ['Depreciation', 10000, 0],
    ['Accumulated Depreciations', 0, 10000],
  ]);

  await bill('Micro Supplier', '2026-05-01', 30000);
  await bill('Big Supplier', '2027-03-31', 45000);
  await journal('2026-08-01', [
    ['Cost of Goods Sold', 50000, 0],
    ['Stock In Hand', 0, 50000],
  ]);
  await journal('2026-08-02', [
    ['HDFC', 90000, 0],
    ['Sales', 0, 90000],
  ]);
  const advance = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
    party: 'Advance Customer',
    date: new Date('2026-09-01T12:00:00'),
    paymentType: 'Receive',
    paymentMethod: 'Cash',
    account: 'Debtors',
    paymentAccount: 'Cash',
    amount: fyo.pesa(15000),
  });
  await advance.sync();
  await advance.submit();
  await journal('2026-10-01', [
    ['Land', 700000, 0],
    ['ICICI', 0, 700000],
  ]);
  await journal('2027-03-30', [
    ['Salary', 12000, 0],
    ['HDFC', 0, 12000],
  ]);
  await journal('2027-03-31', [
    ['Depreciation', 10000, 0],
    ['Accumulated Depreciations', 0, 10000],
  ]);

  const data = await getScheduleData(fyo, YEAR);
  const line = (key: keyof ScheduleData['lines']) =>
    rupees(data, data.lines[key]);

  t.deepEqual(line('shareCapital'), [500000, 500000]);
  t.deepEqual(line('reserves'), [88000, 70000], '70,000 and then 18,000');
  t.deepEqual(line('longTermBorrowings'), [200000, 200000]);
  t.deepEqual(line('shortTermBorrowings'), [700000, 0], 'overdrawn bank');
  t.deepEqual(line('tradePayablesMsme'), [30000, 0]);
  t.deepEqual(line('tradePayablesOthers'), [45000, 0]);
  t.deepEqual(line('otherCurrentLiabilities'), [15000, 0], 'advance');
  t.deepEqual(line('propertyPlantEquipment'), [780000, 90000]);
  t.deepEqual(line('inventories'), [25000, 0]);
  t.deepEqual(line('tradeReceivables'), [100000, 100000]);
  // HDFC 5,80,000 then + 90,000 - 12,000; cash is the advance.
  t.deepEqual(line('cash'), [673000, 580000]);

  t.deepEqual(line('revenue'), [90000, 100000]);
  t.deepEqual(line('purchases'), [75000, 0], 'sold 50,000 + 25,000 in stock');
  t.deepEqual(line('inventoryChanges'), [-25000, 0]);
  t.deepEqual(line('employeeBenefits'), [12000, 0]);
  t.deepEqual(line('depreciation'), [10000, 10000]);
  t.deepEqual(line('otherExpenses'), [0, 20000]);
  t.deepEqual(rupees(data, getProfitTotals(data).profit), [18000, 70000]);

  const liabilities = sumSections(
    data,
    'shareholders',
    'shareApplication',
    'nonCurrentLiabilities',
    'currentLiabilities'
  );
  const assets = sumSections(data, 'nonCurrentAssets', 'currentAssets');
  t.deepEqual(liabilities, assets, 'both sides agree in both years');
  t.deepEqual(rupees(data, assets), [1578000, 770000]);

  // Old Customer's 1,00,000 is from a journal of 1 June 2025.
  t.deepEqual(
    data.receivableAgeing.map((p) => rupees(data, p)),
    [
      [0, 0],
      [0, 0],
      [0, 100000],
      [100000, 0],
      [0, 0],
      [0, 0],
    ]
  );
  const { msme, others } = data.payableAgeing;
  t.deepEqual(rupees(data, msme.buckets[1]), [30000, 0]);
  t.deepEqual(rupees(data, others.buckets[0]), [45000, 0], 'not yet due');
  // Journal entries carry no party, so the books can't say whose these are.
  // The loan is asked about: how much of it is due soon?
  t.deepEqual(
    data.check.map((c) => c.account),
    ['Secured Loans', 'Debtors']
  );

  const loan = await fyo.doc.getDoc(ModelNameEnum.Account, 'Secured Loans');
  await loan.setMultiple({
    loanDueOn: new Date('2027-03-31T00:00:00'),
    loanDueNext: fyo.pesa(50000),
    loanDueBefore: fyo.pesa(0),
  });
  await loan.sync();
  const split = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(split, split.lines.longTermBorrowings), [150000, 200000]);
  t.deepEqual(
    rupees(split, split.lines.shortTermBorrowings),
    [750000, 0],
    'the part due within a year joins the overdrawn bank'
  );
  t.deepEqual(
    split.check.map((c) => c.account),
    ['Debtors']
  );
  // The figures typed for one year still serve as the year before's.
  const next = await getScheduleData(fyo, YEAR + 1);
  t.deepEqual(rupees(next, next.lines.longTermBorrowings), [200000, 150000]);
  t.ok(next.check.some((c) => c.account === 'Secured Loans'));
});

test('a chosen line wins, on the account or its group', async (t) => {
  await journal('2027-03-31', [
    ['Odd Account', 1000, 0],
    ['Cash', 0, 1000],
  ]);
  let data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.otherCurrentAssets), [1000, 0]);
  t.deepEqual(
    data.check.map((c) => c.account),
    ['Odd Account', 'Debtors']
  );

  const choose = async (name: string, scheduleLine: string) => {
    const doc = await fyo.doc.getDoc(ModelNameEnum.Account, name);
    await doc.setAndSync('scheduleLine', scheduleLine);
  };
  await choose('Current Assets', 'longTermLoans');
  data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.longTermLoans)[1], 680000, 'group');

  await choose('Odd Account', 'currentInvestments');
  await choose('Current Assets', AUTOMATIC);
  data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.currentInvestments), [1000, 0]);
  t.deepEqual(
    data.check.map((c) => c.account),
    ['Debtors']
  );

  // A Balance Sheet account can't be moved to the Profit and Loss.
  await choose('Odd Account', 'otherExpenses');
  data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.otherCurrentAssets), [1000, 0]);
  t.ok(data.check.some((c) => c.account === 'Odd Account'));
});

test('stock brought in by an Opening Entry is not a purchase', async (t) => {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Opening Entry',
    date: new Date('2026-04-01T12:00:00'),
    accounts: [
      { account: 'Stock In Hand', debit: fyo.pesa(5000) },
      { account: 'Share Capital', credit: fyo.pesa(5000) },
    ],
  });
  await doc.sync();
  await doc.submit();
  const data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.purchases), [75000, 0]);
  t.deepEqual(rupees(data, data.lines.inventoryChanges), [-25000, 0]);
  await doc.cancel();
});

test('goods received and not billed are unbilled dues', async (t) => {
  await journal('2027-03-31', [
    ['Stock In Hand', 2000, 0],
    ['Stock Received But Not Billed', 0, 2000],
  ]);
  const data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.tradePayablesOthers), [47000, 0]);
  t.deepEqual(rupees(data, data.payableAgeing.others.unbilled), [2000, 0]);
  t.deepEqual(rupees(data, data.lines.purchases), [77000, 0]);
});

test('a loan repayable on demand is short-term', async (t) => {
  await account('Cash Credit SBI', 'Secured Loans', 'Liability');
  await account('Loan on Demand', 'Unsecured Loans', 'Liability');
  await journal('2027-03-31', [
    ['Cash', 3000, 0],
    ['Cash Credit SBI', 0, 2000],
    ['Loan on Demand', 0, 1000],
  ]);
  const data = await getScheduleData(fyo, YEAR);
  t.deepEqual(rupees(data, data.lines.shortTermBorrowings), [753000, 0]);
});

test('old dues are asked about, then move if not expected soon', async (t) => {
  await bill('Big Supplier', '2025-05-01', 8000);
  let data = await getScheduleData(fyo, YEAR);
  t.ok(data.check.some((c) => c.account === 'Big Supplier'));
  const before = rupees(data, data.lines.tradePayablesOthers);

  const supplier = await fyo.doc.getDoc(ModelNameEnum.Party, 'Big Supplier');
  await supplier.setAndSync('oldDuesExpected', 'Within 12 Months');
  data = await getScheduleData(fyo, YEAR);
  t.notOk(data.check.some((c) => c.account === 'Big Supplier'));
  t.deepEqual(rupees(data, data.lines.tradePayablesOthers), before);

  await supplier.setAndSync('oldDuesExpected', 'After 12 Months');
  data = await getScheduleData(fyo, YEAR);
  t.deepEqual(
    rupees(data, data.lines.otherLongTermLiabilities),
    [8000, 0],
    'only the bill that is more than a year late'
  );
  t.deepEqual(rupees(data, data.lines.tradePayablesOthers), [
    before[0] - 8000,
    before[1],
  ]);
  t.deepEqual(rupees(data, data.laterPayables), [8000, 0]);
  t.deepEqual(
    sumSections(data, 'nonCurrentAssets', 'currentAssets'),
    sumSections(
      data,
      'shareholders',
      'shareApplication',
      'nonCurrentLiabilities',
      'currentLiabilities'
    )
  );
});

test('the report shows rounded figures and exact totals', async (t) => {
  const report = new ScheduleBalanceSheet(fyo);
  report.year = String(YEAR);
  report.showIn = 'thousands';
  await report.initialize();
  const find = (label: string) =>
    report.reportData
      .find((r) => r.cells[0].value === label)!
      .cells.slice(2)
      .map((c) => c.rawValue);
  t.deepEqual(find('Total'), [1591, 778]);
  t.deepEqual(find('Reserves and surplus'), [88, 70]);
});

closeTestFyo(fyo, __filename);
