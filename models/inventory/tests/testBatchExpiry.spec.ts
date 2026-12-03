import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  getBatchStock,
  getFirstExpiringBatch,
  isExpired,
} from '../batchExpiry';
import { StockTransfer } from '../StockTransfer';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const location = 'Pharmacy';
const item = 'Syrup';

async function rejects(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    return error as Error;
  }
  return null;
}

test('isExpired allows sale on the expiry day itself', (t) => {
  t.notOk(isExpired('2026-04-15', '2026-04-15'));
  t.ok(isExpired('2026-04-14', '2026-04-15'));
  t.notOk(isExpired(null, '2026-04-15'), 'no expiry date never expires');
  t.end();
});

test('setup stock in four batches', async () => {
  await fyo.doc.getNewDoc(ModelNameEnum.Location, { name: location }).sync();
  const settings = await fyo.doc.getDoc(ModelNameEnum.InventorySettings);
  await settings.setAndSync({ defaultLocation: location, enableBatches: true });
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: item,
      rate: 60,
      trackItem: true,
      hasBatch: true,
      for: 'Both',
    })
    .sync();
  for (const name of ['Customer', 'Supplier']) {
    await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, role: 'Both' }).sync();
  }

  for (const [name, expiryDate] of [
    ['B-OLD', '2026-03-31'],
    ['B-SOON', '2026-05-10'],
    ['B-LATE', '2026-12-31'],
    ['B-NONE', undefined],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Batch, {
        name,
        item,
        expiryDate: expiryDate ? new Date(expiryDate) : undefined,
      })
      .sync();
  }

  const receipt = fyo.doc.getNewDoc(ModelNameEnum.PurchaseReceipt, {
    party: 'Supplier',
    date: '2026-03-01',
    items: ['B-OLD', 'B-SOON', 'B-LATE', 'B-NONE'].map((batch) => ({
      item,
      batch,
      quantity: 10,
      rate: 40,
      location,
    })),
  });
  await receipt.sync();
  await receipt.submit();
});

test('first expiring batch still in date is picked', async (t) => {
  t.equal(
    await getFirstExpiringBatch(fyo, item, location, '2026-04-15'),
    'B-SOON'
  );
  t.equal(
    await getFirstExpiringBatch(fyo, item, location, '2026-03-31'),
    'B-OLD',
    'a batch can still go on its expiry day'
  );
  t.equal(
    await getFirstExpiringBatch(fyo, item, location, '2026-05-11'),
    'B-LATE'
  );
  t.equal(
    await getFirstExpiringBatch(fyo, item, location, '2027-01-05'),
    'B-NONE',
    'batches without expiry come last'
  );
  t.equal(
    await getFirstExpiringBatch(fyo, item, 'Elsewhere', '2026-04-15'),
    undefined,
    'only batches with stock at the location'
  );
});

test('shipment rows default to the first expiring batch', async (t) => {
  const shipment = fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
    party: 'Customer',
    date: '2026-04-15',
  }) as StockTransfer;
  await shipment.append('items', { item, quantity: 2, location });
  await shipment.sync();
  t.equal(shipment.items![0].batch, 'B-SOON');
  await shipment.submit();
});

test('sales invoice rows default to the first expiring batch', async (t) => {
  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Customer',
    date: '2026-04-15',
  }) as Invoice;
  await invoice.append('items', {});
  await invoice.items![0].set('item', item);
  t.equal(invoice.items![0].batch, 'B-SOON');
});

test('expired batches cannot be sold or shipped', async (t) => {
  const shipment = fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
    party: 'Customer',
    date: '2026-04-15',
    items: [{ item, batch: 'B-OLD', quantity: 1, location }],
  });
  const shipError = await rejects(() => shipment.sync());
  t.ok(
    shipError?.message.includes('B-OLD') &&
      shipError.message.includes('expired'),
    `shipment refused (${shipError?.message ?? ''})`
  );

  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Customer',
    date: '2026-04-15',
    account: 'Debtors',
    items: [{ item, batch: 'B-OLD', quantity: 1, rate: 60 }],
  });
  const sellError = await rejects(() => invoice.sync());
  t.ok(sellError?.message.includes('expired'), 'invoice refused');

  const onTheDay = fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
    party: 'Customer',
    date: '2026-03-31',
    items: [{ item, batch: 'B-OLD', quantity: 1, location }],
  });
  t.equal(await rejects(() => onTheDay.sync()), null, 'fine on expiry day');

  const backToSupplier = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    party: 'Supplier',
    date: '2026-04-15',
    account: 'Creditors',
    items: [{ item, batch: 'B-OLD', quantity: 1, rate: 40 }],
  });
  t.equal(
    await rejects(() => backToSupplier.sync()),
    null,
    'purchases are not checked'
  );
});

test('batch expiry report', async (t) => {
  const rows = await getBatchStock(fyo, '2026-04-15', 60);
  t.deepEqual(
    rows.map((r) => [r.batch, r.daysLeft, r.quantity]),
    [
      ['B-OLD', -15, 10],
      ['B-SOON', 25, 8],
    ],
    'expired and expiring within 60 days, with stock left'
  );
  const all = await getBatchStock(fyo, '2026-04-15');
  t.deepEqual(
    all.map((r) => r.batch),
    ['B-OLD', 'B-SOON', 'B-LATE', 'B-NONE']
  );
});

test('party price list is used for its side only', async (t) => {
  await fyo.singles.AccountingSettings?.setAndSync('enablePriceList', true);
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Bandage', rate: 20, for: 'Both' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.PriceList, {
      name: 'Wholesale',
      isEnabled: true,
      isSales: true,
      priceListItem: [{ item: 'Bandage', rate: 15 }],
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Chemist',
      role: 'Both',
      priceList: 'Wholesale',
    })
    .sync();

  const sale = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    date: '2026-04-15',
  }) as Invoice;
  await sale.set('party', 'Chemist');
  t.equal(sale.priceList, 'Wholesale', 'sales invoice takes the party list');
  await sale.append('items', {});
  await sale.items![0].set('item', 'Bandage');
  t.equal(sale.items![0].rate!.float, 15, 'rate from the price list');

  const purchase = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    date: '2026-04-15',
  }) as Invoice;
  await purchase.set('party', 'Chemist');
  t.notOk(purchase.priceList, 'a sales list is not used on purchases');

  const other = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    date: '2026-04-15',
  }) as Invoice;
  await other.set('party', 'Customer');
  t.notOk(other.priceList, 'a party without a list leaves it empty');
});

closeTestFyo(fyo, __filename);
