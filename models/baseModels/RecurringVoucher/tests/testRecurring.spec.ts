import { Invoice } from 'models/baseModels/Invoice/Invoice';
import {
  getFirstOccurrence,
  getOccurrence,
  runRecurringVouchers,
} from 'models/baseModels/RecurringVoucher/recurring';
import { ModelNameEnum } from 'models/types';
import { DateTime } from 'luxon';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Rent Item';
const customer = 'Rent Customer';
let source: Invoice;

const day = (value: unknown) =>
  DateTime.fromJSDate(new Date(value as string)).toISODate();

async function sale(date: string, rate: number) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: customer,
    date: new Date(`${date}T12:00:00`),
    items: [{ item, rate: fyo.pesa(rate), quantity: 2 }],
  }) as Invoice;
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
  return doc;
}

async function schedule(name: string, values: Record<string, unknown>) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.RecurringVoucher, {
    name,
    voucherType: ModelNameEnum.SalesInvoice,
    sourceName: source.name,
    frequency: 'Monthly',
    ...values,
  });
  await doc.sync();
  return doc;
}

async function made(recurring: string, schemaName = 'SalesInvoice') {
  const rows = await fyo.db.getAll(schemaName, {
    fields: ['name', 'date', 'submitted'],
    filters: { recurringVoucher: recurring },
    orderBy: 'date',
    order: 'asc',
  });
  return rows.map((r) => ({
    name: r.name as string,
    date: day(r.date),
    submitted: !!r.submitted,
  }));
}

async function nextDate(name: string) {
  const [row] = await fyo.db.getAll(ModelNameEnum.RecurringVoucher, {
    fields: ['nextDate'],
    filters: { name },
  });
  return day(row.nextDate);
}

test('date math does not drift at month ends', (t) => {
  t.deepEqual(
    [0, 1, 2, 3].map((n) => getOccurrence('2026-01-31', 'Monthly', n)),
    ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']
  );
  t.equal(getOccurrence('2024-02-29', 'Yearly', 1), '2025-02-28');
  t.equal(getOccurrence('2024-02-29', 'Yearly', 4), '2028-02-29');
  t.equal(getOccurrence('2026-11-30', 'Quarterly', 1), '2027-02-28');
  t.equal(getOccurrence('2026-08-31', 'Half-yearly', 1), '2027-02-28');
  t.equal(getOccurrence('2026-12-28', 'Weekly', 1), '2027-01-04');
  t.equal(
    getFirstOccurrence('2026-01-31', 'Monthly', '2026-03-01'),
    '2026-03-31'
  );
  t.end();
});

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 100, unit: 'Unit' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: customer,
      role: 'Customer',
      creditDays: 10,
    })
    .sync();
  source = await sale('2026-01-31', 100);
  t.ok(source.isSubmitted, 'source invoice submitted');
});

test('all missed drafts are made, each on its own date', async (t) => {
  await schedule('Rent', { startDate: new Date('2026-01-31T00:00:00') });
  t.equal(await nextDate('Rent'), '2026-01-31', 'next date is the start');

  const result = await runRecurringVouchers(fyo, '2026-04-30');
  t.deepEqual(result.failed, []);
  const docs = await made('Rent');
  t.deepEqual(
    docs.map((d) => d.date),
    ['2026-02-28', '2026-03-31', '2026-04-30'],
    'source date skipped, month ends kept, today included'
  );
  t.ok(
    docs.every((d) => !d.submitted),
    'left as drafts'
  );
  t.equal(result.made.length, 3);
  t.equal(await nextDate('Rent'), '2026-05-31');

  const copy = (await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    docs[0].name
  )) as Invoice;
  t.equal(copy.baseGrandTotal!.float, 200);
  t.equal(copy.outstandingAmount!.float, 200);
  t.equal(day(copy.dueDate), '2026-03-10', 'due date follows the new date');
});

test('running again, or after a lost next date, makes nothing', async (t) => {
  t.equal((await runRecurringVouchers(fyo, '2026-04-30')).made.length, 0);

  // As if the app stopped before the next date was saved.
  await fyo.db.update(ModelNameEnum.RecurringVoucher, {
    name: 'Rent',
    nextDate: '2026-01-31',
  });
  fyo.doc.removeFromCache(ModelNameEnum.RecurringVoucher, 'Rent');
  const both = await Promise.all([
    runRecurringVouchers(fyo, '2026-04-30'),
    runRecurringVouchers(fyo, '2026-04-30'),
  ]);
  t.equal(both[0].made.length, 0);
  t.equal((await made('Rent')).length, 3);
  t.equal(await nextDate('Rent'), '2026-05-31');
});

test('changing the schedule does not go back over made dates', async (t) => {
  const doc = await fyo.doc.getDoc(ModelNameEnum.RecurringVoucher, 'Rent');
  await doc.load();
  await doc.setAndSync('frequency', 'Quarterly');
  t.equal(await nextDate('Rent'), '2026-07-31');
  await doc.setAndSync('enabled', false);
  t.equal((await runRecurringVouchers(fyo, '2027-01-01')).made.length, 0);
});

test('end date, submit and a failing schedule', async (t) => {
  // Sorted by name, the broken one runs first.
  const cancelled = await sale('2026-05-01', 50);
  await schedule('A Broken', {
    sourceName: cancelled.name,
    startDate: new Date('2026-06-01T00:00:00'),
  });
  await cancelled.cancel();

  await schedule('B Weekly', {
    frequency: 'Weekly',
    startDate: new Date('2026-06-01T00:00:00'),
    endDate: new Date('2026-06-15T00:00:00'),
    submitAutomatically: true,
  });

  const result = await runRecurringVouchers(fyo, '2026-07-31');
  t.equal(result.failed.length, 1);
  t.equal(result.failed[0].recurring, 'A Broken');
  t.equal(await nextDate('A Broken'), '2026-06-01', 'not advanced');
  const docs = await made('B Weekly');
  t.deepEqual(
    docs.map((d) => d.date),
    ['2026-06-01', '2026-06-08', '2026-06-15']
  );
  t.ok(
    docs.every((d) => d.submitted),
    'submitted'
  );
});

test('a voucher that cannot be submitted stays a draft', async (t) => {
  const party = await fyo.doc.getDoc(ModelNameEnum.Party, customer);
  await party.load();
  await party.setAndSync('creditLimit', fyo.pesa(1));

  await schedule('C Limit', {
    startDate: new Date('2026-08-01T00:00:00'),
    submitAutomatically: true,
  });
  const result = await runRecurringVouchers(fyo, '2026-08-01');
  const docs = await made('C Limit');
  t.equal(docs.length, 1);
  t.notOk(docs[0].submitted);
  t.match(
    result.failed.find((f) => f.recurring === 'C Limit')!.message,
    /saved as a draft/
  );
  t.equal(await nextDate('C Limit'), '2026-09-01');
  await party.load();
  await party.setAndSync('creditLimit', fyo.pesa(0));
});

test('journal entries recur, duplicates by hand do not count', async (t) => {
  const entry = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date: new Date('2026-08-15T00:00:00'),
    accounts: [
      { account: 'Cash', debit: fyo.pesa(10), credit: fyo.pesa(0) },
      { account: 'Sales', debit: fyo.pesa(0), credit: fyo.pesa(10) },
    ],
  });
  await entry.sync();
  await entry.submit();
  await schedule('D Journal', {
    voucherType: ModelNameEnum.JournalEntry,
    sourceName: entry.name,
    startDate: new Date('2026-08-15T00:00:00'),
    submitAutomatically: true,
  });
  await runRecurringVouchers(fyo, '2026-09-20');
  const docs = await made('D Journal', 'JournalEntry');
  t.deepEqual(
    docs.map((d) => d.date),
    ['2026-09-15']
  );
  t.ok(docs[0].submitted);

  const copy = (
    await fyo.doc.getDoc(ModelNameEnum.JournalEntry, docs[0].name)
  ).duplicate();
  t.notOk(copy.recurringVoucher);
  t.notOk(copy.recurringDate);
});

test('nothing is made on a LAN computer', async (t) => {
  const path = fyo.db.dbPath;
  fyo.db.dbPath = 'lan://abc';
  const result = await runRecurringVouchers(fyo, '2030-01-01');
  fyo.db.dbPath = path;
  t.equal(result.made.length + result.failed.length, 0);
});

test('an unsubmitted or missing source is refused', async (t) => {
  const draft = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: customer,
    date: new Date(),
    items: [{ item, rate: fyo.pesa(1), quantity: 1 }],
  });
  await draft.sync();
  try {
    await schedule('E Draft', {
      sourceName: draft.name,
      startDate: new Date(),
    });
    t.fail('draft source should be refused');
  } catch (error) {
    t.match(String(error), /submitted voucher/);
  }
});

closeTestFyo(fyo, __filename);
