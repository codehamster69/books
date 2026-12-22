import { Doc } from 'fyo/model/doc';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { StockTransfer } from 'models/inventory/StockTransfer';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

/** Ledger value of stock over a buy, sell and return cycle with GST. */
const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const inHand = 'Stock In Hand';
const cogs = 'Cost of Goods Sold';
const notBilled = 'Stock Received But Not Billed';

const onDay = (day: number) => new Date(`2026-05-0${day}T06:00:00Z`);

async function post<T extends Doc>(doc: T, day: number): Promise<T> {
  if (!(doc instanceof Invoice)) {
    await doc.set('date', onDay(day));
  }
  await doc.sync();
  await doc.submit();
  return doc;
}

/** Debits less credits, for one voucher or for the whole ledger */
async function balance(account: string, referenceName?: string) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['debit', 'credit'],
    filters: { account, ...(referenceName ? { referenceName } : {}) },
  });
  return rows.reduce(
    (sum, { debit, credit }) => sum + Number(debit) - Number(credit),
    0
  );
}

async function stockRate(referenceName: string) {
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.StockLedgerEntry, {
    fields: ['rate'],
    filters: { referenceName },
  });
  return Number(row.rate);
}

test('stock is valued without GST and returns come back at cost', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({
    gstin: '29AAAAA0000A1Z5',
    enableInventory: true,
  });
  for (const values of [
    { name: 'Chair', rate: 100, trackItem: true },
    { name: 'Fitting', rate: 50, itemType: 'Service' },
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { ...values, tax: 'GST-18', for: 'Both' })
      .sync();
  }
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Trader', role: 'Both' })
    .sync();

  const bill = await post(
    fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
      party: 'Trader',
      date: onDay(1),
      account: 'Creditors',
      items: [{ item: 'Chair', quantity: 10, rate: 40 }],
    }) as Invoice,
    1
  );
  const receipt = await post((await bill.getStockTransfer())!, 1);
  t.equal(await balance(inHand, receipt.name), 400, 'GST is not stock value');
  t.equal(await balance(notBilled), 0, 'the bill and the receipt cancel out');

  const invoice = await post(
    fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      party: 'Trader',
      date: onDay(2),
      account: 'Debtors',
      items: [{ item: 'Chair', quantity: 4, rate: 100 }],
    }) as Invoice,
    2
  );
  const shipment = await post((await invoice.getStockTransfer())!, 2);
  t.equal(await balance(cogs, shipment.name), 160);

  const back = await post((await shipment.getReturnDoc())!, 3);
  t.equal(await balance(inHand, back.name), 160, 'stock goes up, at cost');
  t.equal(await balance(cogs, back.name), -160, 'cost of goods sold goes down');
  t.equal(await stockRate(back.name!), 40, 'stock ledger has the cost too');
  t.equal(await balance(inHand), 400);

  const sentBack = await post((await receipt.getReturnDoc())!, 4);
  t.equal(await balance(inHand, sentBack.name), -400);
  t.equal(await balance(inHand), 0, 'nothing left, no value left');
});

test('a shipment with a service on it values only the goods', async (t) => {
  const receipt = await post(
    fyo.doc.getNewDoc(ModelNameEnum.PurchaseReceipt, {
      party: 'Trader',
      items: [{ item: 'Chair', quantity: 2, rate: 40, location: 'Stores' }],
    }) as StockTransfer,
    5
  );
  t.equal(await balance(inHand, receipt.name), 80);
  const shipment = await post(
    fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
      party: 'Trader',
      items: [
        { item: 'Fitting', quantity: 1, rate: 50, location: 'Stores' },
        { item: 'Chair', quantity: 1, rate: 100, location: 'Stores' },
      ],
    }) as StockTransfer,
    6
  );
  t.equal(await balance(cogs, shipment.name), 40);
});

closeTestFyo(fyo, __filename);
