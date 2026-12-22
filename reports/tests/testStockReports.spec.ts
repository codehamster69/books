import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { getItem, getStockMovement } from 'models/inventory/tests/helpers';
import { StockTransfer } from 'models/inventory/StockTransfer';
import { MovementTypeEnum, ValuationMethod } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import {
  getRawStockLedgerEntries,
  getStockBalanceEntries,
  getStockLedgerEntries,
} from 'reports/inventory/helpers';
import { getItemProfit, ItemProfit } from 'reports/ItemProfit/ItemProfit';
import {
  getReorderRows,
  ReorderStatus,
} from 'reports/ReorderStatus/ReorderStatus';
import { getStockAgeing, StockAgeing } from 'reports/StockAgeing/StockAgeing';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { DateTime } from 'luxon';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Aged Item';
const service = 'Untracked Item';
const party = 'Stock Customer';
const supplier = 'Stock Supplier';

const at = (date: string) => DateTime.fromISO(`${date}T12:00`).toJSDate();

async function move(
  type: MovementTypeEnum,
  date: string,
  quantity: number,
  rate: number,
  from?: string,
  to?: string
) {
  const doc = await getStockMovement(
    type,
    at(date),
    [{ item, quantity, rate, from, to }],
    fyo
  );
  await doc.sync();
  await doc.submit();
  return doc;
}

async function invoice(
  date: string,
  rows: { item: string; quantity: number; rate: number }[],
  extra = {}
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party,
    account: 'Debtors',
    date: at(date),
    ...extra,
  }) as Invoice;
  for (const row of rows) {
    await doc.append('items', { ...row, rate: fyo.pesa(row.rate) });
  }
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
  return doc;
}

async function ship(doc: Invoice, date: string, quantity?: number) {
  const shipment = (await doc.getStockTransfer()) as StockTransfer;
  await shipment.set('date', at(date));
  // Services are not shipped.
  for (const row of [...(shipment.items ?? [])]) {
    if (row.item !== item) {
      await shipment.remove('items', row.idx!);
    }
  }
  for (const row of shipment.items ?? []) {
    await row.set('location', 'Stores');
    if (quantity) {
      await row.set('quantity', quantity);
    }
  }
  await shipment.sync();
  await shipment.submit();
  return shipment;
}

async function order(
  schemaName: ModelNameEnum.SalesOrder | ModelNameEnum.PurchaseOrder,
  quantity: number
) {
  const sales = schemaName === ModelNameEnum.SalesOrder;
  const doc = fyo.doc.getNewDoc(schemaName, {
    party: sales ? party : supplier,
    account: sales ? 'Debtors' : 'Creditors',
    date: at('2026-06-01'),
    items: [{ item, quantity, rate: fyo.pesa(10) }],
  });
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
}

async function stockBalance(toDate: string, location?: string) {
  const entries = getStockLedgerEntries(
    await getRawStockLedgerEntries(fyo),
    ValuationMethod.FIFO
  );
  return getStockBalanceEntries(entries, { item, location, toDate }).reduce(
    (sum, row) => ({
      quantity: sum.quantity + row.balanceQuantity,
      value: sum.value + row.balanceValue,
    }),
    { quantity: 0, value: 0 }
  );
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      ...getItem(item, 100),
      reorderLevel: 30,
      reorderQuantity: 25,
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: service, rate: 1, unit: 'Unit' })
    .sync();
  await fyo.doc.getNewDoc(ModelNameEnum.Location, { name: 'Shop' }).sync();
  for (const [name, role] of [
    [party, 'Customer'],
    [supplier, 'Supplier'],
  ]) {
    await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, role }).sync();
  }
  t.end();
});

test('nothing to report before any stock', async (t) => {
  t.equal((await getStockAgeing(fyo, '2026-12-31')).length, 0, 'ageing');
  t.equal((await getItemProfit(fyo)).length, 0, 'profit');
  const [row] = await getReorderRows(fyo);
  t.equal(row.shortfall, 30, 'no stock: short by the level');
  t.equal(row.suggested, 30, 'shortfall above the reorder quantity');
});

test('ageing buckets and transfers', async (t) => {
  const receipt = MovementTypeEnum.MaterialReceipt;
  await move(receipt, '2026-01-01', 10, 50, undefined, 'Stores');
  await move(receipt, '2026-05-01', 10, 60, undefined, 'Stores');
  await move(receipt, '2026-06-30', 10, 70, undefined, 'Stores');
  const cancelled = await move(
    receipt,
    '2026-06-01',
    99,
    1,
    undefined,
    'Stores'
  );
  await cancelled.cancel();
  await move(
    MovementTypeEnum.MaterialTransfer,
    '2026-06-30',
    4,
    50,
    'Stores',
    'Shop'
  );

  const quantities = async (date: string, location?: string) => {
    const [row] = await getStockAgeing(fyo, date, location);
    const balance = await stockBalance(date, location);
    t.equal(row.quantity, balance.quantity, `${date} quantity agrees`);
    t.equal(row.value, balance.value, `${date} value agrees`);
    t.equal(
      row.buckets.reduce((a, b) => a + b.quantity, 0),
      balance.quantity,
      'bucket quantities add up'
    );
    t.equal(
      row.buckets.reduce((a, b) => a + b.value, 0),
      balance.value,
      'bucket values add up'
    );
    return row.buckets.map((b) => b.quantity).join(',');
  };

  // Ages on 30 Jun: 180, 60 and 0 days.
  t.equal(await quantities('2026-06-30'), '10,10,0,10,0', 'age kept');
  t.equal(await quantities('2026-07-01'), '10,0,10,0,10', 'next day moves on');
  t.equal(await quantities('2026-06-30', 'Shop'), '0,0,0,4,0', 'moved lot');
});

test('profit matches deliveries across periods', async (t) => {
  // Billed in July, part delivered in August.
  const first = await invoice('2026-07-10', [
    { item, quantity: 8, rate: 100 },
    { item: service, quantity: 1, rate: 500 },
  ]);
  await ship(first, '2026-08-05', 6);

  const [aged, other] = await getItemProfit(fyo, '2026-07-01', '2026-07-31');
  t.equal(aged.quantity, 8);
  t.equal(aged.sales.float, 800);
  t.equal(aged.notDelivered, 2);
  t.equal(aged.cost.float, 300, 'six oldest at 50');
  t.equal(aged.costedSales.float, 600);
  t.equal(other.trackItem, false);
  t.equal(other.sales.float, 500);
  t.equal((await getItemProfit(fyo, '2026-08-01', '2026-08-31')).length, 0);

  // Credit note for 4, in August, against the July bill.
  const note = (await first.getReturnDoc()) as Invoice;
  await note.set('date', at('2026-08-20'));
  await note.items![0].set('quantity', -4);
  await note.items![1].set('quantity', -1);
  await note.runFormulas();
  await note.sync();
  await note.submit();
  const returned = await getItemProfit(fyo, '2026-08-20', '2026-08-20');
  t.equal(returned[0].quantity, -4);
  t.equal(returned[0].sales.float, -400);
  t.equal(returned[0].cost.float, -150, 'cost back at the sale rate');

  const both = await getItemProfit(fyo, '2026-07-01', '2026-08-31');
  t.equal(both[0].quantity, 4, 'net of returns');
  t.equal(both[0].sales.float, 400);
  t.equal(both[0].cost.float, 150);
  t.equal(both[0].notDelivered, 1);
});

test('discounts, cancelled bills and the report total', async (t) => {
  await fyo.singles.AccountingSettings!.set('enableDiscounting', true);
  await fyo.singles.AccountingSettings!.set('discountAccount', 'Sales');
  const doc = await invoice('2026-09-10', [{ item, quantity: 2, rate: 100 }], {
    discountPercent: 10,
  });
  await ship(doc, '2026-09-10');
  const cancelled = await invoice('2026-09-11', [
    { item, quantity: 1, rate: 100 },
  ]);
  await cancelled.cancel();
  await invoice('2026-09-12', [{ item: service, quantity: 1, rate: 40 }]);

  const [row] = await getItemProfit(fyo, '2026-09-01', '2026-09-30');
  t.equal(row.quantity, 2, 'cancelled bill left out');
  t.equal(row.sales.float, 180, 'invoice discount taken off');

  const report = new ItemProfit(fyo);
  report.fromDate = '2026-09-01';
  report.toDate = '2026-09-30';
  await report.initialize();
  const cells = report.reportData.map((r) => r.cells.map((c) => c.rawValue));
  t.equal(cells[1][4], '', 'untracked cost is blank');
  t.equal(cells[2][2], 220, 'total sales include all items');
  t.equal(cells[2][4], cells[0][4], 'total cost is tracked items only');
  t.equal(cells[2][5], 180 - row.cost.float);
});

test('delivery before the bill, and through an order', async (t) => {
  // Delivered in October, billed from the shipment in November.
  const shipment = fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
    party,
    date: at('2026-10-20'),
    items: [{ item, quantity: 1, rate: fyo.pesa(100), location: 'Stores' }],
  }) as StockTransfer;
  await shipment.sync();
  await shipment.submit();
  t.equal((await getItemProfit(fyo, '2026-10-01', '2026-10-31')).length, 0);

  const bill = (await shipment.getInvoice()) as Invoice;
  await bill.set('date', at('2026-11-02'));
  await bill.set('account', 'Debtors');
  await bill.runFormulas();
  await bill.sync();
  await bill.submit();

  // Bill and shipment made separately against one sales order.
  const so = fyo.doc.getNewDoc(ModelNameEnum.SalesOrder, {
    party,
    account: 'Debtors',
    date: at('2026-11-03'),
    items: [{ item, quantity: 2, rate: fyo.pesa(100) }],
  });
  await so.runFormulas();
  await so.sync();
  await so.submit();
  const orderItem = (so.items as { name: string }[])[0].name;
  const sent = fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
    party,
    order: so.name,
    date: at('2026-11-04'),
    items: [
      {
        item,
        quantity: 2,
        rate: fyo.pesa(100),
        location: 'Stores',
        orderItem,
      },
    ],
  }) as StockTransfer;
  await sent.sync();
  await sent.submit();
  await invoice('2026-11-05', [{ item, quantity: 2, rate: 100 }], {
    order: so.name,
  });

  const [row] = await getItemProfit(fyo, '2026-11-01', '2026-11-30');
  t.equal(row.quantity, 3);
  t.equal(row.notDelivered, 0, 'both bills found their goods');
  t.ok(row.cost.float >= 150, `cost taken from stock: ${row.cost.float}`);
});

test('reorder counts open orders', async (t) => {
  const [before] = await getReorderRows(fyo);
  t.equal(before.inStock, (await stockBalance('2099-01-01')).quantity);
  await order(ModelNameEnum.SalesOrder, 5);
  await order(ModelNameEnum.PurchaseOrder, 2);
  const [row] = await getReorderRows(fyo);
  t.equal(row.onOrder, 2);
  t.equal(row.committed, 5);
  const available = row.inStock + 2 - 5;
  t.equal(row.shortfall, 30 - available);
  t.equal(row.suggested, Math.max(30 - available, 25));

  await order(ModelNameEnum.PurchaseOrder, 100);
  const report = new ReorderStatus(fyo);
  await report.initialize();
  t.equal(report.reportData.length, 0, 'filtered out by default');
  await report.set('onlyShortfall', false);
  t.equal(report.reportData.length, 1, 'shown without the filter');

  const ageing = new StockAgeing(fyo);
  await ageing.initialize();
  t.equal(ageing.reportData.length, 2, 'one item and the total');
});

closeTestFyo(fyo, __filename);
