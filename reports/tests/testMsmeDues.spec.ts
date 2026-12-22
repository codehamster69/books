import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { PurchaseInvoice } from 'models/baseModels/PurchaseInvoice/PurchaseInvoice';
import { ModelNameEnum } from 'models/types';
import { getMsmeDues, MsmeDues } from 'reports/MsmeDues/MsmeDues';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Due Item';

async function supplier(name: string, extra: Record<string, unknown>) {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name, role: 'Supplier', ...extra })
    .sync();
}

async function bill(party: string, date: Date, rate: number) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    party,
    date,
    items: [{ item, rate: fyo.pesa(rate), quantity: 1 }],
  }) as PurchaseInvoice;
  await doc.runFormulas();
  await doc.sync();
  await doc.submit();
  return doc;
}

async function pay(invoice: Invoice, date: Date, amount: number) {
  const payment = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
    party: invoice.party,
    date,
    paymentType: 'Pay',
    paymentMethod: 'Cash',
    account: 'Cash',
    paymentAccount: invoice.account,
    amount: fyo.pesa(amount),
    for: [
      {
        referenceType: invoice.schemaName,
        referenceName: invoice.name,
        amount: fyo.pesa(amount),
      },
    ],
  });
  await payment.sync();
  await payment.submit();
}

test('nothing found before any MSME supplier', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 1, unit: 'Unit' })
    .sync();
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('enablePartialPayment', true);
  t.deepEqual(await getMsmeDues(fyo, { asOfDate: '2026-03-31' }), []);
  const report = new MsmeDues(fyo);
  await report.setReportData();
  t.equal(report.reportData.length, 0);
});

test('Udyam number format is checked', async (t) => {
  try {
    await supplier('Bad Udyam', {
      msmeType: 'Micro',
      udyamNumber: 'UDYAM-1-2',
    });
    t.fail('bad number accepted');
  } catch (error) {
    t.match(String(error), /must look like/);
  }
  await supplier('Micro Co', {
    msmeType: 'Micro',
    udyamNumber: 'udyam-mh-01-0000001',
  });
  t.equal(
    await fyo.getValue(ModelNameEnum.Party, 'Micro Co', 'udyamNumber'),
    'UDYAM-MH-01-0000001'
  );
});

let part: PurchaseInvoice;

test('dues as on a date', async (t) => {
  await supplier('Small Co', { msmeType: 'Small', msmePaymentDays: 90 });
  await supplier('Trader Co', { msmeType: 'Micro', msmeTrader: true });
  await supplier('Medium Co', { msmeType: 'Medium' });
  await supplier('Plain Co', {});

  part = await bill('Micro Co', new Date(2026, 0, 1, 0, 30), 1000);
  await bill('Small Co', new Date(2026, 1, 14, 12), 500);
  for (const name of ['Trader Co', 'Medium Co', 'Plain Co']) {
    await bill(name, new Date(2026, 0, 1, 12), 100);
  }
  const paid = await bill('Micro Co', new Date(2026, 0, 2), 50);
  await pay(paid, new Date(2026, 0, 3), 50);

  // Paid after the date (just past midnight): still owed on 31 March.
  await pay(part, new Date(2026, 3, 1, 0, 30), 400);

  const dues = await getMsmeDues(fyo, { asOfDate: '2026-03-31' });
  t.deepEqual(
    dues.map((d) => [d.party, d.daysAllowed, d.dueBy, d.outstanding]),
    [
      ['Micro Co', 15, '2026-01-16', 1000],
      ['Small Co', 45, '2026-03-31', 500],
    ]
  );
  t.equal(dues[0].daysLate, 74);
  t.equal(dues[0].amountLate, 1000);
  t.equal(dues[1].daysLate, 0, 'due today is not late');
  t.equal(dues[1].amountLate, 0);
  t.equal(dues[1].interest, 0);

  // 16.5% on 1000; compounded on 16 February and 16 March.
  const first = 1000 * (1 + (31 * 16.5) / 36500);
  const second = first * (1 + (28 * 16.5) / 36500);
  const last = second * (1 + (15 * 16.5) / 36500);
  t.ok(
    Math.abs(dues[0].interest - (last - 1000)) < 0.001,
    `interest ${dues[0].interest}`
  );

  const later = await getMsmeDues(fyo, { asOfDate: '2026-04-01' });
  t.equal(later[0].outstanding, 600, 'payment counted from its day');
});

test('late only and Form 1 views, total row', async (t) => {
  const late = await getMsmeDues(fyo, {
    asOfDate: '2026-03-31',
    view: 'Late',
  });
  t.deepEqual(
    late.map((d) => d.party),
    ['Micro Co']
  );

  const form1 = async (asOfDate: string) =>
    (await getMsmeDues(fyo, { asOfDate, view: 'Form1' })).map((d) => d.party);
  t.deepEqual(await form1('2026-02-15'), [], '45 days is not more than 45');
  t.deepEqual(await form1('2026-02-16'), ['Micro Co']);
  t.deepEqual(await form1('2026-04-01'), ['Micro Co', 'Small Co']);

  const report = new MsmeDues(fyo);
  report.asOfDate = '2026-03-31';
  await report.setReportData();
  const total = report.reportData.at(-1)!.cells;
  t.match(total[0].value, /43B\(h\)/);
  t.equal(total[8].rawValue, 1000, 'total late');
});

test('a return against the bill reduces what is owed', async (t) => {
  const doc = await bill('Micro Co', new Date(2026, 4, 1), 300);
  const note = (await doc.getReturnDoc()) as PurchaseInvoice;
  await note.set('date', new Date(2026, 4, 2));
  await note.runFormulas();
  await note.sync();
  await note.submit();
  const dues = await getMsmeDues(fyo, { asOfDate: '2026-06-30' });
  t.notOk(dues.some((d) => d.name === doc.name || d.name === note.name));
});

test('a cancelled bill is owed only until it was cancelled', async (t) => {
  const doc = await bill('Micro Co', new Date(2026, 4, 3), 70);
  await doc.cancel();
  const names = async (asOfDate: string) =>
    (await getMsmeDues(fyo, { asOfDate })).map((d) => d.name);
  t.ok((await names('2026-06-30')).includes(doc.name!));
  t.notOk((await names('2099-01-01')).includes(doc.name!));
});

closeTestFyo(fyo, __filename);
