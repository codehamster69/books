import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { Invoice } from '../Invoice/Invoice';
import { Payment } from '../Payment/Payment';

/**
 * New parties are "Both" unless told otherwise, and so are most imported
 * ones: buying from them must pay money out, never take it in.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const PARTY = 'Gupta Traders';

async function makeBill(schemaName: string, quantity = 1, extra = {}) {
  const bill = fyo.doc.getNewDoc(schemaName, {
    party: PARTY,
    items: [{ item: 'Sugar', rate: 100, quantity }],
    ...extra,
  }) as Invoice;
  await bill.runFormulas();
  await bill.sync();
  await bill.submit();
  return bill;
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Sugar', rate: 100, for: 'Both' })
    .sync();
  const party = fyo.doc.getNewDoc(ModelNameEnum.Party, { name: PARTY });
  await party.sync();
  t.equal(party.role, 'Both');
});

test('bills to and from the party use the usual accounts', async (t) => {
  const sale = await makeBill(ModelNameEnum.SalesInvoice);
  t.equal(sale.account, 'Debtors');
  const purchase = await makeBill(ModelNameEnum.PurchaseInvoice);
  t.equal(purchase.account, 'Creditors');
});

test('paying a purchase bill pays money out', async (t) => {
  const bill = await makeBill(ModelNameEnum.PurchaseInvoice, 2);
  const payment = bill.getPayment()!;
  await payment.runFormulas();
  t.equal(payment.paymentType, 'Pay');
  t.equal(payment.account, 'Cash');
  t.equal(payment.paymentAccount, 'Creditors');

  await payment.sync();
  await payment.submit();
  const [cash] = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['debit', 'credit'],
    filters: { referenceName: payment.name!, account: 'Cash' },
  });
  t.equal(Number(cash.debit), 0);
  t.equal(Number(cash.credit), 200, 'cash goes down');
});

test('being paid for a sale takes money in', async (t) => {
  const bill = await makeBill(ModelNameEnum.SalesInvoice, 3);
  const payment = bill.getPayment()!;
  await payment.runFormulas();
  t.equal(payment.paymentType, 'Receive');
  t.equal(payment.account, 'Debtors');
  t.equal(payment.paymentAccount, 'Cash');
});

test('a payment without a bill keeps the chosen direction', async (t) => {
  for (const paymentType of ['Pay', 'Receive']) {
    const payment = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
      paymentType,
    }) as Payment;
    await payment.set('party', PARTY);
    t.equal(payment.paymentType, paymentType);
  }
});

test('an unnamed entry never takes the name of a saved one', async (t) => {
  const address = {
    addressLine1: '12 MG Road',
    city: 'Pune',
    country: 'India',
  };
  // The name a freshly opened app gives to the first new address.
  const first = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    ...address,
    name: 'New Address 01',
  });
  await first.sync();
  const second = fyo.doc.getNewDoc(
    ModelNameEnum.Address,
    { ...address, name: 'New Address 01' },
    false
  );
  await second.sync();
  t.equal(first.name, 'New Address 01');
  t.notEqual(second.name, first.name);
  t.ok(await fyo.db.exists(ModelNameEnum.Address, second.name!));
});

test('a refused save does not leave the entry marked as saving', async (t) => {
  const party = fyo.doc.getNewDoc(ModelNameEnum.Address, {});
  try {
    await party.sync();
    t.fail('needs an address line');
  } catch {
    t.equal(party.isSyncing, false);
  }
});

closeTestFyo(fyo, __filename);
