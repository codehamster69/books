import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { PurchaseInvoice } from 'models/baseModels/PurchaseInvoice/PurchaseInvoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Bill Item';

async function bill(
  billNo: string,
  date: Date,
  extra: Record<string, unknown> = {}
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    party: 'Supplier A',
    date,
    billNo,
    items: [{ item, rate: fyo.pesa(100), quantity: 1 }],
    ...extra,
  }) as PurchaseInvoice;
  await doc.runFormulas();
  await doc.sync();
  return doc;
}

async function refused(doc: Invoice) {
  try {
    await doc.submit();
  } catch (error) {
    return String(error);
  }
  return '';
}

let first: PurchaseInvoice;

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 100, unit: 'Unit' })
    .sync();
  for (const name of ['Supplier A', 'Supplier B']) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name, role: 'Supplier' })
      .sync();
  }
  first = await bill(' INV/7 ', new Date(2025, 3, 1, 0, 30));
  await first.submit();
  t.ok(first.isSubmitted);
});

test('same supplier, number and year is refused', async (t) => {
  const doc = await bill('inv/7', new Date(2026, 2, 31, 23, 30));
  t.match(await refused(doc), new RegExp(`already entered in ${first.name!}`));
  t.notOk(doc.isSubmitted);
});

test('the bill date decides the year', async (t) => {
  const doc = await bill('INV/7', new Date(2026, 3, 5), {
    billDate: new Date(2026, 2, 30),
  });
  t.match(await refused(doc), /already entered/);
});

test('other year, supplier, or no number is allowed', async (t) => {
  for (const doc of [
    await bill('INV/7', new Date(2026, 3, 1, 0, 30)),
    await bill('INV/7', new Date(2025, 4, 1), { party: 'Supplier B' }),
    await bill('  ', new Date(2025, 4, 1)),
    await bill('', new Date(2025, 4, 1)),
  ]) {
    t.equal(await refused(doc), '');
  }
});

test('returns, cancelled bills and imports are exempt', async (t) => {
  const debitNote = (await first.getReturnDoc()) as PurchaseInvoice;
  debitNote.billNo = 'INV/7';
  await debitNote.set('date', new Date(2025, 4, 2));
  await debitNote.runFormulas();
  await debitNote.sync();
  t.equal(await refused(debitNote), '', 'debit note with the same number');

  const imported = await bill('INV/7', new Date(2025, 4, 3));
  imported.skipDuplicateBillCheck = true;
  t.equal(await refused(imported), '', 'importer may repeat a number');

  await imported.cancel();
  await debitNote.cancel();
  await first.load();
  await first.cancel();
  const again = await bill('INV/7', new Date(2025, 4, 4));
  t.equal(await refused(again), '', 'cancelled bills do not count');
});

closeTestFyo(fyo, __filename);
