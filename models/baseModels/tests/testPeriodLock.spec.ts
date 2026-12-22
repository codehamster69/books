import { Invoice } from 'models/baseModels/Invoice/Invoice';
import {
  getStockMovement,
  getStockTransfer,
} from 'models/inventory/tests/helpers';
import { MovementTypeEnum } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { Doc } from 'fyo/model/doc';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Lock Item';
const party = 'Lock Party';
const location = 'Stores';

// Local times just inside and just outside the lock of 31 March 2026.
const before = new Date(2026, 0, 10, 12);
const lastLocked = new Date(2026, 2, 31, 23, 30);
const firstOpen = new Date(2026, 3, 1, 0, 30);

async function setLock(day: Date | null) {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('booksLockedUpto', day as Date);
}

async function save(doc: Doc) {
  await doc.runFormulas();
  await doc.sync();
  return doc;
}

async function sale(date: Date) {
  return (await save(
    fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      party,
      date,
      items: [{ item, rate: fyo.pesa(100), quantity: 1 }],
    })
  )) as Invoice;
}

async function counts() {
  return [
    await fyo.db.count(ModelNameEnum.AccountingLedgerEntry),
    await fyo.db.count(ModelNameEnum.StockLedgerEntry),
    await fyo.db.count(ModelNameEnum.Payment),
  ].join();
}

async function refused(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    return String(error);
  }
  return '';
}

async function isStored(doc: Doc, field: 'submitted' | 'cancelled') {
  const [row] = await fyo.db.getAllRaw(doc.schemaName, {
    fields: [field],
    filters: { name: doc.name! },
  });
  return !!row[field];
}

let posted: Doc[] = [];
let drafts: Doc[] = [];

async function makeDocs(date: Date) {
  const invoice = await sale(date);
  const payment = await save(
    fyo.doc.getNewDoc(ModelNameEnum.Payment, {
      party,
      date,
      paymentType: 'Receive',
      paymentMethod: 'Cash',
      account: 'Debtors',
      paymentAccount: 'Cash',
      amount: fyo.pesa(10),
    })
  );
  const journal = await save(
    fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
      entryType: 'Journal Entry',
      date,
      accounts: [
        { account: 'Cash', debit: fyo.pesa(5), credit: fyo.pesa(0) },
        { account: 'Sales', debit: fyo.pesa(0), credit: fyo.pesa(5) },
      ],
    })
  );
  const movement = await save(
    await getStockMovement(
      MovementTypeEnum.MaterialReceipt,
      // Stock must be in before it can go out.
      new Date(date.getTime() - 60 * 60 * 1000),
      [{ item, to: location, quantity: 10, rate: 1 }],
      fyo
    )
  );
  const receipt = await save(
    await getStockTransfer(
      ModelNameEnum.PurchaseReceipt,
      party,
      date,
      [{ item, location, quantity: 1, rate: 1 }],
      fyo
    )
  );
  const shipment = await save(
    await getStockTransfer(
      ModelNameEnum.Shipment,
      party,
      date,
      [{ item, location, quantity: 1, rate: 1 }],
      fyo
    )
  );
  return [movement, receipt, shipment, invoice, payment, journal];
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: item,
      rate: 100,
      unit: 'Unit',
      trackItem: true,
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: party,
      role: 'Both',
      defaultAccount: 'Debtors',
    })
    .sync();
  if (!(await fyo.db.exists(ModelNameEnum.Location, location))) {
    await fyo.doc.getNewDoc(ModelNameEnum.Location, { name: location }).sync();
  }
  posted = await makeDocs(before);
  for (const doc of posted) {
    await doc.submit();
  }
  drafts = await makeDocs(lastLocked);
  t.pass('documents before the lock: posted and draft');
});

test('nothing in the locked period can be submitted', async (t) => {
  await setLock(new Date(2026, 2, 31));
  const start = await counts();
  for (const doc of drafts) {
    const error = await refused(() => doc.submit());
    t.match(error, /Books are locked up to .*cannot be submitted/, doc.name);
    t.notOk(await isStored(doc, 'submitted'), 'stays a draft');
  }
  t.equal(await counts(), start, 'nothing was written');
});

test('nothing in the locked period can be cancelled or deleted', async (t) => {
  const start = await counts();
  for (const doc of [...posted].reverse()) {
    t.match(await refused(() => doc.cancel()), /cannot be cancelled/);
    t.notOk(await isStored(doc, 'cancelled'), `${doc.name!} not cancelled`);
    t.match(await refused(() => doc.delete()), /immutable/);
  }
  t.equal(await counts(), start, 'nothing was written');
});

test('the day after the lock is open', async (t) => {
  const doc = await sale(firstOpen);
  await doc.submit();
  t.ok(doc.isSubmitted);
  await doc.cancel();
  t.ok(doc.isCancelled);
});

test('cancelling an invoice checks its payments first', async (t) => {
  await setLock(null);
  const invoice = await sale(firstOpen);
  await invoice.submit();
  const payment = invoice.getPayment()!;
  await payment.set('date', before);
  await payment.set('paymentAccount', 'Cash');
  await payment.sync();
  await payment.submit();
  await setLock(new Date(2026, 2, 31));

  const start = await counts();
  await invoice.load();
  t.match(await refused(() => invoice.cancel()), /Payment .*cannot be cancel/);
  t.notOk(await isStored(invoice, 'cancelled'), 'invoice not cancelled');
  t.equal(await counts(), start, 'nothing was written');
});

test('automatic payment dated now is checked before the invoice', async (t) => {
  await setLock(new Date());
  const tomorrow = new Date(Date.now() + 36 * 60 * 60 * 1000);
  const invoice = await sale(tomorrow);
  invoice.makeAutoPayment = true;
  const start = await counts();
  t.match(await refused(() => invoice.submit()), /automatic payment/);
  t.notOk(await isStored(invoice, 'submitted'));
  t.equal(await counts(), start, 'nothing was written');
});

test('removing the lock opens the period', async (t) => {
  await setLock(null);
  const rows = await fyo.db.getSingleValues('booksLockedUpto');
  t.notOk(rows[0]?.value, 'cleared in the database');
  for (const doc of drafts) {
    await doc.submit();
    t.ok(doc.isSubmitted, doc.name);
  }
});

closeTestFyo(fyo, __filename);
