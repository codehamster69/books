import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import { getCashFlow } from 'reports/CashFlow/CashFlow';
import { getRatios } from 'reports/RatioAnalysis/RatioAnalysis';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const bank = 'Flow Test Bank';
const customer = 'Flow Customer';
const item = 'Flow Item';

async function journal(date: string, lines: [string, number, number][]) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date: new Date(date),
    accounts: lines.map(([account, debit, credit]) => ({
      account,
      debit: fyo.pesa(debit),
      credit: fyo.pesa(credit),
    })),
  });
  await doc.sync();
  await doc.submit();
}

test('setup a small business year', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Account, {
      name: bank,
      parentAccount: 'Bank Accounts',
      rootType: 'Asset',
      accountType: 'Bank',
      isGroup: false,
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: item,
      rate: 100,
      unit: 'Unit',
      tax: 'GST-18',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: customer, role: 'Customer' })
    .sync();

  // Before the period: opening cash of 2,000 from capital.
  await journal('2026-03-15', [
    ['Cash', 2000, 0],
    ['Shareholders Funds', 0, 2000],
  ]);
  // In the period.
  await journal('2026-04-01', [
    ['Cash', 100000, 0],
    ['Shareholders Funds', 0, 100000],
  ]);
  await journal('2026-04-02', [
    [bank, 50000, 0],
    ['Secured Loans', 0, 50000],
  ]);
  await journal('2026-04-03', [
    ['Office Equipments', 30000, 0],
    [bank, 0, 30000],
  ]);
  await journal('2026-04-04', [
    ['Office Rent', 5000, 0],
    ['Cash', 0, 5000],
  ]);
  await journal('2026-04-05', [
    [bank, 10000, 0],
    ['Cash', 0, 10000],
  ]);

  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: customer,
    account: 'Debtors',
    date: new Date('2026-04-10'),
    items: [{ item, rate: fyo.pesa(1000), quantity: 1, tax: 'GST-18' }],
  }) as Invoice;
  await invoice.sync();
  await invoice.submit();

  const payment = invoice.getPayment() as Payment;
  await payment.set('date', new Date('2026-04-12'));
  await payment.set('amount', fyo.pesa(1180));
  await payment.set('paymentAccount', 'Cash');
  await payment.sync();
  await payment.submit();
  t.pass();
});

test('cash flow traces cash to operating, investing and financing', async (t) => {
  const flow = await getCashFlow(fyo, {
    fromDate: '2026-04-01',
    toDate: '2027-03-31',
  });
  t.equal(flow.opening, 2000, 'opening cash');
  t.deepEqual(flow.sections.operating, [
    { account: 'Debtors', amount: 1180 },
    { account: 'Office Rent', amount: -5000 },
  ]);
  t.deepEqual(flow.sections.investing, [
    { account: 'Office Equipments', amount: -30000 },
  ]);
  t.deepEqual(flow.sections.financing, [
    { account: 'Shareholders Funds', amount: 100000 },
    { account: 'Secured Loans', amount: 50000 },
  ]);
  t.equal(flow.netChange, 116180, 'cash to bank transfer is left out');
  t.equal(flow.closing, flow.opening + flow.netChange, 'closing reconciles');
});

test('ratio analysis', async (t) => {
  const r = await getRatios(fyo, {
    fromDate: '2026-04-01',
    toDate: '2027-03-31',
  });
  // Cash 2000+100000-5000-10000+1180 = 88180; bank 50000-30000+10000 = 30000.
  t.equal(r.currentAssets, 118180, 'cash and bank, debtors settled');
  t.equal(r.currentLiabilities, 180, 'GST payable');
  t.equal(r.workingCapital, 118000);
  t.equal(r.loans, 50000);
  t.equal(r.sales, 1000);
  t.equal(r.netProfit, -4000, 'sales 1000 less rent 5000');
  t.equal(r.capital, 98000, 'capital 102000 less the loss');
  t.equal(r.currentRatio, 656.56);
  t.equal(r.debtEquity, 0.51);
  t.equal(r.grossProfitPercent, 100);
  t.equal(r.netProfitPercent, -400);
});

closeTestFyo(fyo, __filename);
