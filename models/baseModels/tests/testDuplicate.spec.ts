import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

/** Create > Duplicate must give an entry that can be saved. */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('copies of a bill and of a journal entry can be saved', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Sugar', rate: 100, for: 'Both' })
    .sync();
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name: 'Mehta' }).sync();

  const bill = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Mehta',
    items: [{ item: 'Sugar', rate: 100, quantity: 2 }],
  });
  const entry = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date: '2026-06-01',
    accounts: [
      { account: 'Cash', debit: 50, credit: 0 },
      { account: 'Debtors', debit: 0, credit: 50 },
    ],
  });

  for (const doc of [bill, entry]) {
    await doc.runFormulas();
    await doc.sync();
    await doc.submit();
    const copy = doc.duplicate();
    await copy.sync();
    t.ok(copy.inserted, `${doc.schemaName} copy is saved`);
    t.notEqual(copy.name, doc.name);
    t.notOk(copy.submitted);
  }
});

closeTestFyo(fyo, __filename);
