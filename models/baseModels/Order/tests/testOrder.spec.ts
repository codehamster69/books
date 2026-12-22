import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { SalesQuote } from 'models/baseModels/SalesQuote/SalesQuote';
import { StockTransfer } from 'models/inventory/StockTransfer';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getPendingOrderLines } from '../fulfilment';
import { Order } from '../Order';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const location = 'Store';

async function rejects(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    return error as Error;
  }
  return null;
}

async function newOrder(
  schemaName: ModelNameEnum.SalesOrder | ModelNameEnum.PurchaseOrder,
  party: string,
  items: { item: string; quantity: number; rate: number }[]
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party,
    date: '2026-04-01',
    items,
  }) as Order;
  await doc.sync();
  await doc.submit();
  return doc;
}

function quantities(doc: { items?: { item?: string; quantity?: number }[] }) {
  return (doc.items ?? []).map((row) => [row.item, row.quantity]);
}

test('setup', async () => {
  await fyo.doc.getNewDoc(ModelNameEnum.Location, { name: location }).sync();
  const settings = await fyo.doc.getDoc(ModelNameEnum.InventorySettings);
  await settings.setAndSync('defaultLocation', location);

  for (const [name, rate, trackItem, use] of [
    ['Pen', 10, true, 'Both'],
    ['Ink', 50, true, 'Both'],
    ['Delivery', 100, false, 'Sales'],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { name, rate, trackItem, for: use })
      .sync();
  }

  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Supplier', role: 'Supplier' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Customer', role: 'Customer' })
    .sync();
});

test('purchase order: partial receipts and bills', async (t) => {
  const order = await newOrder(ModelNameEnum.PurchaseOrder, 'Supplier', [
    { item: 'Pen', quantity: 10, rate: 8 },
    { item: 'Ink', quantity: 4, rate: 45 },
  ]);

  const entries = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    filters: { referenceName: order.name! },
  });
  t.equal(entries.length, 0, 'an order posts nothing to the ledger');

  const receipt = (await order.getStockTransfer())!;
  t.equal(receipt.schemaName, ModelNameEnum.PurchaseReceipt);
  t.equal(receipt.order, order.name, 'receipt points back to the order');
  t.deepEqual(quantities(receipt), [
    ['Pen', 10],
    ['Ink', 4],
  ]);
  await receipt.items![0].set('quantity', 6);
  await receipt.items![1].set('quantity', 4);
  await receipt.sync();
  await receipt.submit();

  t.deepEqual(
    (await order.getFulfilment()).map((l) => [l.item, l.delivered, l.billed]),
    [
      ['Pen', 6, 0],
      ['Ink', 4, 0],
    ],
    'receipt counts as delivered'
  );

  const second = (await order.getStockTransfer())!;
  t.deepEqual(quantities(second), [['Pen', 4]], 'only the rest is pending');
  await second.items![0].set('quantity', 5);
  const over = await rejects(() => second.sync());
  t.ok(
    over?.message.includes('only 4 of 10'),
    `receiving more than ordered is refused (${over?.message ?? ''})`
  );

  const bill = (await order.getInvoice())!;
  t.equal(bill.schemaName, ModelNameEnum.PurchaseInvoice);
  t.deepEqual(quantities(bill), [
    ['Pen', 10],
    ['Ink', 4],
  ]);
  t.equal(bill.items![0].rate!.float, 8, 'order rate kept, not item rate');
  await bill.items![0].set('quantity', 6);
  await bill.sync();
  await bill.submit();
  t.equal(bill.grandTotal!.float, 6 * 8 + 4 * 45, 'bill total');

  const rest = (await order.getInvoice())!;
  t.deepEqual(quantities(rest), [['Pen', 4]], 'only the rest is left to bill');

  const blocked = await rejects(() => order.cancel());
  t.ok(blocked, 'order with live documents cannot be cancelled');
});

test('sales order from a quote, billed then shipped from the invoice', async (t) => {
  const stock = fyo.doc.getNewDoc(ModelNameEnum.PurchaseReceipt, {
    party: 'Supplier',
    date: '2026-03-01',
    items: [{ item: 'Pen', quantity: 50, rate: 8, location }],
  });
  await stock.sync();
  await stock.submit();

  const quote = fyo.doc.getNewDoc(ModelNameEnum.SalesQuote, {
    party: 'Customer',
    date: '2026-04-01',
    items: [
      { item: 'Pen', quantity: 20, rate: 12 },
      { item: 'Delivery', quantity: 1, rate: 100 },
    ],
  }) as SalesQuote;
  await quote.sync();
  await quote.submit();

  const order = (await quote.getOrder()) as Order;
  t.equal(order.schemaName, ModelNameEnum.SalesOrder);
  t.equal(order.quote, quote.name, 'order keeps the quote reference');
  await order.sync();
  await order.submit();

  const invoice = (await order.getInvoice()) as Invoice;
  t.equal(invoice.quote, quote.name, 'invoice keeps the quote reference');
  await invoice.items![0].set('quantity', 15);
  await invoice.sync();
  await invoice.submit();

  const shipment = (await invoice.getStockTransfer()) as StockTransfer;
  t.equal(shipment.order, order.name, 'shipment from invoice keeps the order');
  // Shipping from an invoice also lists services; nothing to ship there.
  shipment.items = shipment.items!.filter((row) => row.item !== 'Delivery');
  t.deepEqual(quantities(shipment), [['Pen', 15]]);
  await shipment.sync();
  await shipment.submit();

  t.deepEqual(
    (await order.getFulfilment()).map((l) => [
      l.item,
      l.ordered,
      l.delivered,
      l.billed,
    ]),
    [
      ['Pen', 20, 15, 15],
      ['Delivery', 1, 1, 1],
    ],
    'services need no delivery'
  );

  const nextShipment = (await order.getStockTransfer())!;
  t.deepEqual(quantities(nextShipment), [['Pen', 5]]);
  await nextShipment.sync();
  await nextShipment.submit();

  const lastInvoice = (await order.getInvoice()) as Invoice;
  t.deepEqual(quantities(lastInvoice), [['Pen', 5]]);
  await lastInvoice.sync();
  await lastInvoice.submit();
  t.equal(await order.getInvoice(), null, 'nothing left to bill');
  t.equal(await order.getStockTransfer(), null, 'nothing left to ship');

  // Cancelling the documents frees the order.
  await lastInvoice.cancel();
  t.deepEqual(
    quantities((await order.getInvoice())!),
    [['Pen', 5]],
    'a cancelled bill reopens the line'
  );
});

test('bills show what is still to be sent when goods go against the order', async (t) => {
  const order = await newOrder(ModelNameEnum.SalesOrder, 'Customer', [
    { item: 'Pen', quantity: 10, rate: 12 },
  ]);
  const ship = async (quantity: number) => {
    const shipment = (await order.getStockTransfer())!;
    await shipment.items![0].set('quantity', quantity);
    await shipment.sync();
    await shipment.submit();
    return shipment;
  };
  const left = async (name: string) => {
    const doc = (await fyo.doc.getDoc(
      ModelNameEnum.SalesInvoice,
      name
    )) as Invoice;
    return [doc.stockNotTransferred, doc.items![0].stockNotTransferred];
  };

  await ship(3);
  const bill = (await order.getInvoice())!;
  await bill.items![0].set('quantity', 6);
  await bill.sync();
  await bill.submit();
  t.deepEqual(await left(bill.name!), [3, 3], 'sent before the bill');

  const rest = (await order.getInvoice())!;
  await rest.sync();
  await rest.submit();
  t.deepEqual(await left(rest.name!), [4, 4], 'second bill');

  const more = await ship(5);
  t.deepEqual(await left(bill.name!), [0, 0], 'the oldest bill first');
  t.deepEqual(await left(rest.name!), [2, 2], 'then the next');
  const last = (await rest.getStockTransfer())!;
  t.deepEqual(quantities(last), [['Pen', 2]], 'only the rest is sent');

  await more.cancel();
  t.deepEqual(await left(rest.name!), [4, 4], 'taken back from the newest');
  t.deepEqual(await left(bill.name!), [3, 3]);
  await ship(7);
  t.deepEqual(await left(rest.name!), [0, 0], 'all sent');
});

test('a cancelled order cannot be billed', async (t) => {
  const order = await newOrder(ModelNameEnum.SalesOrder, 'Customer', [
    { item: 'Ink', quantity: 2, rate: 60 },
  ]);
  const invoice = (await order.getInvoice())!;
  await order.cancel();
  const error = await rejects(() => invoice.sync());
  t.ok(error?.message.includes('cancelled'), 'refused');
});

test('pending order lines report what is left', async (t) => {
  const purchase = await getPendingOrderLines(fyo, ModelNameEnum.PurchaseOrder);
  t.deepEqual(
    purchase.map((l) => [l.item, l.ordered, l.delivered, l.billed]),
    [['Pen', 10, 6, 6]],
    'fully received and billed lines drop out'
  );
  t.equal(purchase[0].date, '2026-04-01');

  const sales = await getPendingOrderLines(fyo, ModelNameEnum.SalesOrder);
  t.deepEqual(
    sales.map((l) => [l.item, l.delivered, l.billed]),
    [['Pen', 20, 15]],
    'cancelled orders are left out'
  );
  t.equal(
    (await getPendingOrderLines(fyo, ModelNameEnum.SalesOrder, 'Supplier'))
      .length,
    0,
    'party filter'
  );
});

closeTestFyo(fyo, __filename);
