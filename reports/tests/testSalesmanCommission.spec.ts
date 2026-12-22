import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { getSalesmanCommission } from 'reports/SalesmanCommission/SalesmanCommission';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Commission Item';
const customer = 'Commission Customer';
const period = { fromDate: '2026-04-01', toDate: '2026-04-30' };

async function sale(date: Date, rate: number, extra = {}) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: customer,
    date,
    items: [{ item, rate: fyo.pesa(rate), quantity: 1 }],
    ...extra,
  }) as Invoice;
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
  return doc;
}

async function pay(invoice: Invoice, date: string, amount: number, extra = {}) {
  const payment = invoice.getPayment()!;
  await payment.runFormulas();
  await payment.set({
    date: new Date(`${date}T12:00:00`),
    amount: fyo.pesa(amount),
    ...extra,
  });
  payment.for = [];
  await payment.append('for', {
    referenceType: ModelNameEnum.SalesInvoice,
    referenceName: invoice.name,
    amount: fyo.pesa(amount),
  });
  await payment.sync();
  await payment.submit();
  await invoice.load();
  return payment;
}

const get = async (salesPerson?: string) =>
  await getSalesmanCommission(fyo, { ...period, salesPerson });

test('setup', async (t) => {
  await fyo.singles.AccountingSettings!.setAndSync(
    'enablePartialPayment',
    true
  );
  await fyo.singles.AccountingSettings!.setAndSync(
    'enableInvoiceReturns',
    true
  );
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: item,
      rate: 1,
      unit: 'Unit',
      tax: 'GST-18',
    })
    .sync();
  for (const [name, commissionOn] of [
    ['Asha', 'Sales'],
    ['Bala', 'Amount Received'],
    ['Idle', 'Sales'],
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.SalesPerson, {
        name,
        commissionPercent: 10,
        commissionOn,
      })
      .sync();
  }
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: customer,
      role: 'Customer',
      salesPerson: 'Asha',
    })
    .sync();
  t.pass('salesmen, party and taxed item');
});

test('nothing found', async (t) => {
  t.deepEqual(await get(), { rows: [], entries: [] });
});

test('salesman comes from the party, can be changed or cleared', async (t) => {
  const make = (extra = {}) =>
    fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      party: customer,
      date: new Date('2025-01-01'),
      items: [{ item, rate: fyo.pesa(1), quantity: 1 }],
      ...extra,
    }) as Invoice;

  const doc = make();
  await doc.runFormulas();
  await doc.sync();
  t.equal(doc.salesPerson, 'Asha');

  await doc.set('salesPerson', '');
  await doc.sync();
  t.notOk(doc.salesPerson, 'stays cleared');

  const other = make({ salesPerson: 'Bala' });
  await other.runFormulas();
  await other.sync();
  t.equal(other.salesPerson, 'Bala', 'a chosen salesman is kept');
});

test('net sales leave out GST and deduct returns', async (t) => {
  // Date boundaries: first and last moment of the period count.
  const first = await sale(new Date(2026, 3, 1, 0, 5), 1000);
  await sale(new Date(2026, 3, 30, 23, 50), 500);
  await sale(new Date(2026, 2, 31, 23, 50), 7000);
  await sale(new Date(2026, 4, 1, 0, 5), 7000);
  const cancelled = await sale(new Date(2026, 3, 10), 900);
  await cancelled.cancel();

  const ret = (await first.getReturnDoc())!;
  await ret.set('date', new Date(2026, 3, 15));
  await ret.sync();
  await ret.submit();
  t.equal(ret.salesPerson, 'Asha', 'copied to the return');

  const { rows } = await get();
  t.equal(rows.length, 1);
  t.equal(rows[0].netSales, 500, '1000 + 500 - 1000');
  t.equal(rows[0].commission, 50);
});

test('commission on receipts uses the share before GST', async (t) => {
  const doc = await sale(new Date(2026, 1, 1), 2000, { salesPerson: 'Bala' });
  t.equal(doc.baseGrandTotal!.float, 2360);
  await pay(doc, '2026-03-31', 118); // before the period
  await pay(doc, '2026-04-05', 1180);
  const cancelled = await pay(doc, '2026-04-06', 236);
  await cancelled.cancel();

  await doc.load();
  // TDS held back by the customer, booked to a tax account.
  await fyo.doc
    .getNewDoc(ModelNameEnum.Account, {
      name: 'TDS Receivable',
      parentAccount: 'Duties and Taxes',
      rootType: 'Liability',
      accountType: 'Tax',
    })
    .sync();
  await pay(doc, '2026-04-07', 40, { paymentAccount: 'TDS Receivable' });

  const { rows, entries } = await get('Bala');
  t.equal(rows[0].netSales, 0, 'invoice is outside the period');
  t.equal(rows[0].received, 1000, '1180 is 1000 before 18% GST');
  t.equal(rows[0].commission, 100);
  t.equal(entries.length, 1);
  t.equal(entries[0].invoice, doc.name);

  const all = await get();
  t.deepEqual(
    all.rows.map((r) => r.salesPerson),
    ['Asha', 'Bala'],
    'salesmen with nothing are left out'
  );
  t.equal((await get('Idle')).rows.length, 0);
});

closeTestFyo(fyo, __filename);
