import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { Payment } from 'models/baseModels/Payment/Payment';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import {
  OutstandingPayables,
  OutstandingReceivables,
} from 'reports/Outstanding/Outstanding';
import test from 'tape';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';

let database: DatabaseManager;
const fyo = new Fyo({
  DatabaseDemux: class extends DatabaseManager {
    constructor() {
      super();
      database = this;
    }
  },
  AuthDemux: DummyAuthDemux,
  isTest: true,
  isElectron: false,
});
setupTestFyo(fyo, __filename);

const customer = 'Ageing Customer';
const supplier = 'Ageing Supplier';
const otherCustomer = 'Other Ageing Customer';
const item = 'Ageing Item';

async function invoice(
  type: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  date: string,
  rate: string
) {
  const doc = fyo.doc.getNewDoc(type, {
    party,
    date: new Date(date),
    items: [{ item, rate: fyo.pesa(rate), quantity: 1 }],
  }) as Invoice;
  await doc.sync();
  await doc.runFormulas();
  await doc.submit();
  return doc;
}

async function payment(
  party: string,
  paymentType: 'Receive' | 'Pay',
  date: string,
  amount: string,
  against?: Invoice,
  allocated = amount
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.Payment, {
    party,
    paymentType,
    paymentMethod: 'Cash',
    date: new Date(date),
    amount: fyo.pesa(amount),
    for: against
      ? [
          {
            referenceType: against.schemaName,
            referenceName: against.name!,
            amount: fyo.pesa(allocated),
          },
        ]
      : [],
  }) as Payment;
  await doc.sync();
  await doc.submit();
  return doc;
}

function rowAmounts(
  report: OutstandingReceivables | OutstandingPayables,
  party: string
) {
  return report.reportData
    .find(({ cells }) => cells[0].rawValue === party)
    ?.cells.slice(1)
    .map(({ rawValue }) => fyo.pesa(rawValue as string).store);
}

function amounts(...decimals: string[]) {
  return decimals.map((decimal) => fyo.pesa(decimal).store);
}

test('receivables age open balances by posting day and include customer advances', async (t) => {
  await fyo.singles.AccountingSettings!.setAndSync(
    'enablePartialPayment',
    true
  );
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 1, unit: 'Unit' })
    .sync();
  for (const [name, role] of [
    [customer, 'Customer'],
    [supplier, 'Supplier'],
    [otherCustomer, 'Customer'],
  ]) {
    await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, role }).sync();
  }

  const sale = ModelNameEnum.SalesInvoice;
  const thirty = await invoice(sale, customer, '2024-03-01', '0.11');
  const thirtyOne = await invoice(sale, customer, '2024-02-29', '0.22');
  await invoice(sale, customer, '2024-01-31', '0.33');
  await invoice(sale, customer, '2024-01-30', '0.44');
  await invoice(sale, customer, '2024-01-01', '0.55');
  await invoice(sale, customer, '2023-12-31', '0.66');
  const sameDay = await invoice(sale, customer, '2024-03-31T23:59:59Z', '0.77');
  const settled = await invoice(sale, customer, '2024-02-01', '0.08');
  await invoice(sale, customer, '2024-04-01', '9.99');
  await invoice(sale, otherCustomer, '2024-03-15', '1.00');

  const partial = await payment(
    customer,
    'Receive',
    '2024-03-15',
    '0.01',
    thirty
  );
  await payment(customer, 'Receive', '2024-03-16', '0.07');
  await payment(customer, 'Receive', '2024-03-20', '0.08', settled);
  await payment(customer, 'Receive', '2024-04-01', '0.03', sameDay);

  await partial.cancel();
  await thirtyOne.cancel();

  const report = new OutstandingReceivables(fyo);
  report.asOfDate = '2024-03-31';
  await report.initialize();

  t.deepEqual(
    rowAmounts(report, customer),
    amounts('0.87', '0.55', '0.99', '0.66', '-0.07', '3.00'),
    'as-of cutoff uses posting day, historical allocations and cancellations'
  );
  t.deepEqual(
    rowAmounts(report, otherCustomer),
    amounts('1.00', '0', '0', '0', '0', '1.00'),
    'other parties are shown separately'
  );

  await report.set('party', customer);
  t.notOk(
    rowAmounts(report, otherCustomer),
    'party filter excludes other customers'
  );

  await report.set('asOfDate', '2099-01-01');
  t.deepEqual(
    rowAmounts(report, customer),
    amounts('0', '0', '0', '12.82', '-0.07', '12.75'),
    'later cutoff reflects payments and cancellations'
  );

  // Older databases have no due-date column. A database with an extension can
  // provide due dates, while invoices with NULL still use their posting dates.
  const knex = database.db!.knex!;
  await knex.schema.alterTable(sale, (table) => table.date('dueDate'));
  await knex(sale)
    .where({ name: thirty.name })
    .update({ dueDate: '2024-04-01' });
  report.asOfDate = '2024-03-31';
  await report.setReportData();
  t.deepEqual(
    rowAmounts(report, customer),
    amounts('0.87', '0.55', '0.99', '0.66', '-0.07', '3.00'),
    'future due dates fall in the first bucket'
  );

  await knex(sale)
    .where({ name: thirty.name })
    .update({ dueDate: '2024-01-30' });
  await report.setReportData();
  t.deepEqual(
    rowAmounts(report, customer),
    amounts('0.77', '0.55', '1.09', '0.66', '-0.07', '3.00'),
    'due date takes priority when present'
  );
});

test('payables show supplier invoices and advances independently of receivables', async (t) => {
  const bill = await invoice(
    ModelNameEnum.PurchaseInvoice,
    supplier,
    '2024-02-10',
    '0.51'
  );
  await payment(supplier, 'Pay', '2024-03-01', '0.12', bill);
  await payment(supplier, 'Pay', '2024-03-18', '0.19');

  const report = new OutstandingPayables(fyo);
  report.asOfDate = '2024-03-31';
  await report.initialize();
  t.deepEqual(
    rowAmounts(report, supplier),
    amounts('0', '0.39', '0', '0', '-0.19', '0.20'),
    'supplier advance is netted separately alongside open bills'
  );
  t.notOk(rowAmounts(report, customer), 'customer balances are excluded');
});

test('a credit note settles the invoice first; only the paid part is refundable', async (t) => {
  const sale = await invoice(
    ModelNameEnum.SalesInvoice,
    otherCustomer,
    '2024-04-01',
    '1.00'
  );
  await payment(otherCustomer, 'Receive', '2024-04-05', '0.40', sale);

  const creditNote = await sale.getReturnDoc();
  if (!creditNote) {
    t.fail('sales invoice has no return document');
    return;
  }
  await creditNote.set('date', new Date('2024-04-15'));
  await creditNote.sync();
  await creditNote.submit();
  await creditNote.load();
  await sale.load();

  t.equal(sale.outstandingAmount!.float, 0, 'the unpaid 0.60 is settled');
  t.equal(creditNote.settledAmount!.float, 0.6, 'settlement kept on the note');
  t.equal(
    creditNote.outstandingAmount!.float,
    0.4,
    'only what was paid is due back'
  );

  const refund = await payment(
    otherCustomer,
    'Pay',
    '2024-04-20',
    '0.10',
    creditNote
  );
  await refund.cancel();

  // Unallocated advance
  await payment(otherCustomer, 'Receive', '2024-05-02', '0.10');

  const report = new OutstandingReceivables(fyo);
  report.asOfDate = '2024-06-01';
  report.party = otherCustomer;
  await report.initialize();
  t.deepEqual(
    rowAmounts(report, otherCustomer),
    amounts('0', '-0.30', '1.00', '0', '-0.10', '0.60'),
    'refund due less the refund made by then, the March invoice and the advance'
  );

  const payables = new OutstandingPayables(fyo);
  payables.asOfDate = '2024-06-01';
  payables.party = otherCustomer;
  await payables.initialize();
  t.notOk(
    rowAmounts(payables, otherCustomer),
    'a refund allocated to a credit note does not create a supplier advance'
  );

  await report.set('asOfDate', '2024-04-10');
  t.deepEqual(
    rowAmounts(report, otherCustomer),
    amounts('1.60', '0', '0', '0', '0', '1.60'),
    'before the credit note the invoice balance is still open'
  );

  await report.set('asOfDate', '2099-01-01');
  t.deepEqual(
    rowAmounts(report, otherCustomer),
    amounts('0', '0', '0', '0.60', '-0.10', '0.50'),
    'after cancelling the refund the whole refund is due again'
  );

  const party = await fyo.doc.getDoc(ModelNameEnum.Party, otherCustomer);
  t.equal(
    (party.outstandingAmount as Money).float,
    0.6,
    'party balance nets the refund due against the March invoice'
  );

  await creditNote.cancel();
  await sale.load();
  t.equal(
    sale.outstandingAmount!.float,
    0.6,
    'cancelling the credit note gives the settlement back'
  );
});

closeTestFyo(fyo, __filename);
