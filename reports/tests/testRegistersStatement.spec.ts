import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import { getPartyStatement } from 'reports/PartyStatement/PartyStatement';
import { getRegister } from 'reports/Registers/Registers';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const customer = 'Register Customer';
const returnCustomer = 'Return Customer';
const item = 'Register Item';
let returned: Invoice;

async function sale(date: string, rate: number, party = customer) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party,
    date: new Date(date),
    items: [{ item, rate: fyo.pesa(rate), quantity: 1, tax: 'GST-18' }],
  }) as Invoice;
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
  return doc;
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: item,
      rate: 100,
      unit: 'Unit',
      tax: 'GST-18',
    })
    .sync();
  for (const name of [customer, returnCustomer]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name, role: 'Customer' })
      .sync();
  }

  await sale('2026-03-25', 50); // before the range
  await sale('2026-04-02', 1000);
  returned = await sale('2026-04-05', 400, returnCustomer);
  await sale('2026-04-10', 500);
  const cancelled = await sale('2026-04-12', 300);
  await cancelled.cancel();

  const ret = (await returned.getReturnDoc()) as Invoice;
  await ret.set('date', new Date('2026-04-15'));
  await ret.runFormulas();
  await ret.sync();
  await ret.submit();

  const payment = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
    party: customer,
    paymentType: 'Receive',
    paymentMethod: 'Cash',
    date: new Date('2026-04-20'),
    amount: fyo.pesa(200),
  }) as Payment;
  await payment.runFormulas();
  await payment.sync();
  await payment.submit();
  t.pass();
});

test('sales register lists bills in range with tax columns', async (t) => {
  const { rows, taxAccounts } = await getRegister(
    fyo,
    ModelNameEnum.SalesInvoice,
    { fromDate: '2026-04-01', toDate: '2026-04-30' }
  );
  t.ok(taxAccounts.length >= 1, `tax columns: ${taxAccounts.join(', ')}`);
  t.deepEqual(
    rows.map((r) => [r.netTotal, r.isReturn]),
    [
      [1000, false],
      [400, false],
      [500, false],
      [-400, true],
    ],
    'cancelled and out-of-range bills are left out; return is negative'
  );

  for (const row of rows) {
    const tax = Object.values(row.taxes).reduce((a, b) => a + b, 0);
    t.equal(
      Math.round((row.netTotal + tax) * 100),
      Math.round(row.grandTotal * 100),
      `${row.name}: taxable + taxes = total`
    );
  }
  const tax = Object.values(rows[0].taxes).reduce((a, b) => a + b, 0);
  t.equal(tax, 180, '18% GST on 1000');
});

test('party statement has opening, running and closing balance', async (t) => {
  const data = await getPartyStatement(fyo, {
    party: customer,
    fromDate: '2026-04-01',
    toDate: '2026-04-30',
  });
  t.equal(data.opening, 59, 'opening is the March bill (50 + 18%)');
  t.deepEqual(
    data.lines.map((l) => [l.voucherType, l.debit, l.credit, l.balance]),
    [
      ['SalesInvoice', 1180, 0, 1239],
      ['SalesInvoice', 590, 0, 1829],
      ['Payment', 0, 200, 1629],
    ],
    'cancelled bill and its reversal are hidden'
  );
  t.equal(data.closing, 1629);
  t.equal(data.totalDebit, 1770);
  t.equal(data.totalCredit, 200);
});

closeTestFyo(fyo, __filename);
