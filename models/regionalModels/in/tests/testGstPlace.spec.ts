import test from 'tape';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { GSTR1 } from 'reports/GoodsAndServiceTax/GSTR1';
import { GSTR2 } from 'reports/GoodsAndServiceTax/GSTR2';
import { getGstTaxFor } from 'regional/in/gstPlace';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '27AAPFU0939F1ZV'; // Maharashtra
const karnatakaGstin = '29AAAAA0000A1ZY';
const localGstin = '27AAACR5055K1Z7'; // Maharashtra

type InvoiceSchema = ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice;

function accountsOf(doc: Invoice) {
  return (doc.taxes ?? []).map((tax) => tax.account).sort();
}

function lineTaxes(doc: Invoice) {
  return (doc.items ?? []).map((row) => row.tax);
}

/** An invoice filled in the way the form fills it: field by field. */
async function typeInvoice(
  schemaName: InvoiceSchema,
  steps: [string, unknown][]
) {
  const doc = fyo.doc.getNewDoc(schemaName) as Invoice;
  await doc.set('date', '2026-11-10');
  for (const [fieldname, value] of steps) {
    if (fieldname === 'item') {
      await doc.append('items', { item: value as string, quantity: 1 });
      const row = doc.items!.at(-1)!;
      await row.set('item', value as string);
      await row.set('rate', fyo.pesa(1000));
    } else {
      await doc.set(fieldname, value as string);
    }
  }
  if (!doc.account) {
    await doc.set(
      'account',
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors'
    );
  }
  return doc;
}

test('setup: company in Maharashtra, parties, GST-18 item', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', companyGstin);
  await settings.sync();

  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Laptop bag',
      rate: 1000,
      tax: 'GST-18',
      hsnCode: '4202',
      for: 'Both',
    })
    .sync();

  const noState = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Bengaluru, no state',
    addressLine1: 'MG Road',
    city: 'Bengaluru',
    country: 'India',
  });
  await noState.sync();

  for (const [name, gstin, address] of [
    ['Karnataka buyer', karnatakaGstin, undefined],
    ['Karnataka buyer, address without state', karnatakaGstin, noState.name],
    ['Local buyer', localGstin, undefined],
    ['Karnataka supplier', karnatakaGstin, undefined],
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, {
        name,
        gstin,
        gstType: 'Registered Regular',
        address,
      })
      .sync();
  }
  t.end();
});

test('tax template follows the GST type, keeping the rate', async (t) => {
  t.equal(await getGstTaxFor(fyo, 'GST-18', true), 'IGST-18');
  t.equal(await getGstTaxFor(fyo, 'IGST-18', false), 'GST-18');
  t.equal(await getGstTaxFor(fyo, 'GST-18', false), 'GST-18');
  t.equal(await getGstTaxFor(fyo, 'GST-5', undefined), 'GST-5', 'unknown');
  t.equal(
    await getGstTaxFor(fyo, 'Exempt-GST-0', true),
    'Exempt-GST-0',
    'exempt carries no tax head to switch'
  );
  t.end();
});

test('sale to another state charges IGST (party first)', async (t) => {
  const doc = await typeInvoice(ModelNameEnum.SalesInvoice, [
    ['party', 'Karnataka buyer'],
    ['item', 'Laptop bag'],
  ]);
  t.equal(doc.placeOfSupply, 'Karnataka', 'place from the buyer GSTIN');
  t.deepEqual(lineTaxes(doc), ['IGST-18']);
  await doc.sync();
  await doc.submit();
  t.deepEqual(accountsOf(doc), ['IGST']);
  t.equal(doc.taxes![0].amount!.float, 180);
  t.equal(doc.grandTotal!.float, 1180);
  t.end();
});

test('choosing the party after the items switches the lines', async (t) => {
  const doc = await typeInvoice(ModelNameEnum.SalesInvoice, [
    ['item', 'Laptop bag'],
    ['party', 'Karnataka buyer'],
  ]);
  t.deepEqual(lineTaxes(doc), ['IGST-18'], 'switched to IGST');
  t.deepEqual(accountsOf(doc), ['IGST']);

  await doc.set('party', 'Local buyer');
  t.equal(doc.placeOfSupply, 'Maharashtra');
  t.deepEqual(lineTaxes(doc), ['GST-18'], 'back to CGST + SGST');
  t.deepEqual(accountsOf(doc), ['CGST', 'SGST']);
  t.equal(doc.grandTotal!.float, 1180, 'same total either way');

  await doc.set('placeOfSupply', 'Karnataka');
  t.deepEqual(lineTaxes(doc), ['IGST-18'], 'place of supply typed in');
  t.end();
});

test('invoices made in code pick the type too', async (t) => {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Karnataka buyer',
    date: '2026-11-11',
    account: 'Debtors',
    items: [{ item: 'Laptop bag', quantity: 2, rate: 1000 }],
  }) as Invoice;
  await doc.sync();
  t.equal(doc.placeOfSupply, 'Karnataka');
  t.deepEqual(accountsOf(doc), ['IGST']);
  t.equal(doc.taxes![0].amount!.float, 360);
  t.end();
});

test('purchase from another state charges IGST', async (t) => {
  const doc = await typeInvoice(ModelNameEnum.PurchaseInvoice, [
    ['item', 'Laptop bag'],
    ['party', 'Karnataka supplier'],
  ]);
  t.deepEqual(lineTaxes(doc), ['IGST-18']);
  await doc.sync();
  await doc.submit();
  t.deepEqual(accountsOf(doc), ['IGST']);
  t.end();
});

test('a return of an inter-state sale keeps IGST', async (t) => {
  const sale = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Karnataka buyer',
    date: '2026-11-12',
    account: 'Debtors',
    items: [{ item: 'Laptop bag', quantity: 1, rate: 1000 }],
  }) as Invoice;
  await sale.sync();
  await sale.submit();

  const ret = (await sale.getReturnDoc())!;
  await ret.sync();
  await ret.submit();
  t.equal(ret.placeOfSupply, 'Karnataka');
  t.deepEqual(accountsOf(ret), ['IGST']);
  t.equal(ret.taxes![0].amount!.float, -180);
  t.end();
});

test('GST returns use the buyer GSTIN state when nothing else says', async (t) => {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Karnataka buyer, address without state',
    date: '2026-11-13',
    account: 'Debtors',
    items: [{ item: 'Laptop bag', quantity: 1, rate: 1000 }],
  }) as Invoice;
  await doc.sync();
  // As on invoices saved before the place of supply was stored.
  await fyo.db.update(ModelNameEnum.SalesInvoice, {
    name: doc.name!,
    placeOfSupply: '',
  });
  await doc.submit();

  const report = new GSTR1(fyo);
  report.fromDate = '2026-11-01';
  report.toDate = '2026-11-30';
  const rows = await report.getGstrRows();
  const row = rows.find((r) => r.invNo === doc.name)!;
  t.equal(row.place, 'Karnataka');
  t.equal(row.inState, false);
  t.equal(row.igstAmt, 180);

  for (const r of rows.filter((r) => r.partyName.startsWith('Karnataka'))) {
    t.equal(r.place, 'Karnataka', `${r.invNo} in Karnataka`);
    t.notOk(r.cgstAmt, `${r.invNo} has no CGST`);
  }

  const purchases = new GSTR2(fyo);
  purchases.fromDate = '2026-11-01';
  purchases.toDate = '2026-11-30';
  const [bill] = await purchases.getGstrRows();
  t.equal(bill.place, 'Karnataka');
  t.equal(bill.inState, false);
  t.end();
});

closeTestFyo(fyo, __filename);
