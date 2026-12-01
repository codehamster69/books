import { TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { parseCSV } from 'utils/csvParser';
import { GSTR1 } from '../GSTR1';
import { getGstrCsvData, getGstrJsonData } from '../gstExporter';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const customerGstin = '29AAAAA0000A1Z5';
const template = 'My GST 18';

async function submitInvoice(party: string, address?: string) {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: party,
      gstType: 'Registered Regular',
      gstin: customerGstin,
      address,
    })
    .sync();
  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party,
    date: '2026-04-15',
    account: 'Debtors',
    items: [1, 2].map((quantity) => ({ item: 'Pen', rate: 100, quantity })),
  });
  await invoice.sync();
  await invoice.submit();
  return invoice.name!;
}

interface ExportedInvoice {
  inum: string;
  pos: string;
  itms: {
    num: number;
    itm_det: { rt: number; txval: number; camt: number; samt: number };
  }[];
}

async function exportInvoice(name: string) {
  const report = new GSTR1(fyo);
  report.fromDate = '2026-04-01';
  report.toDate = '2026-04-30';
  await report.initialize();
  const data = JSON.parse(await getGstrJsonData(report)) as {
    b2b: { ctin: string; inv: ExportedInvoice[] }[];
  };
  const customer = data.b2b.find(({ ctin }) => ctin === customerGstin)!;
  return { invoice: customer.inv.find(({ inum }) => inum === name)!, report };
}

test('B2B export uses template details and invoice line order', async (t) => {
  const gst = await fyo.doc.getDoc(ModelNameEnum.Tax, 'GST-18');
  await fyo.doc
    .getNewDoc(ModelNameEnum.Tax, {
      name: template,
      details: (gst.details as TaxDetail[]).map(({ account, rate }) => ({
        account,
        rate,
      })),
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Pen',
      rate: 100,
      unit: 'Unit',
      for: 'Sales',
      tax: template,
      hsnCode: '9608',
    })
    .sync();
  const { invoice, report } = await exportInvoice(
    await submitInvoice('Karnataka customer')
  );
  t.equal(
    invoice.pos,
    '29',
    'customer GSTIN supplies the state when no address is set'
  );
  t.deepEqual(
    invoice.itms.map(({ num }) => num),
    [1, 2],
    'numbers items within the invoice'
  );
  t.deepEqual(
    invoice.itms.map(({ itm_det }) => [
      itm_det.rt,
      itm_det.txval,
      itm_det.camt,
      itm_det.samt,
    ]),
    [
      [18, 100, 9, 9],
      [18, 200, 18, 18],
    ],
    'exports each line with both GST components'
  );
  t.equal(report.gstrRows![0].rate, 18, 'CSV source counts the GST rate once');
  t.ok(
    (await getGstrCsvData(report)).includes('Karnataka'),
    'CSV uses the state name'
  );
});

test('B2B export prefers the billing address over the customer GSTIN', async (t) => {
  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Kerala billing address',
    addressLine1: 'Main Road',
    city: 'Kochi',
    country: 'India',
    state: 'Kerala',
  });
  await address.sync();
  const { invoice } = await exportInvoice(
    await submitInvoice('Kerala customer', address.name)
  );
  t.equal(
    invoice.pos,
    '32',
    'Kerala billing address takes precedence over Karnataka GSTIN'
  );
});

test('mixed-rate exports keep each slab and fall back to the company state', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', '07AAAAA0000A1Z5');
  await settings.sync();
  const tax = fyo.doc.getNewDoc(ModelNameEnum.Tax, {
    name: 'Special slab',
    details: [
      { account: 'CGST', rate: 20 },
      { account: 'SGST', rate: 20 },
    ],
  });
  await tax.sync();
  const lines = [
    { item: 'New slab item', tax: tax.name },
    { item: 'Exempt item', tax: 'Exempt-GST-0' },
    { item: 'Another new slab item', tax: tax.name },
  ];
  for (const { item, tax } of lines) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { name: item, rate: 100, tax })
      .sync();
  }
  const party = fyo.doc.getNewDoc(ModelNameEnum.Party, {
    name: 'Walk-in customer',
  });
  await party.sync();
  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: party.name,
    account: 'Debtors',
    date: '2026-04-15',
    items: lines.map(({ item }) => ({ item, quantity: 1, rate: 100 })),
  });
  await invoice.sync();
  await invoice.submit();

  const report = new GSTR1(fyo);
  report.fromDate = '2026-04-01';
  report.toDate = '2026-04-30';
  report.transferType = 'B2CS';
  await report.initialize();
  const { b2cs } = JSON.parse(await getGstrJsonData(report)) as {
    b2cs: { rt: number; txval: number; pos: string }[];
  };
  t.deepEqual(
    b2cs.map(({ rt, txval, pos }) => [rt, txval, pos]),
    [
      [40, 200, '07'],
      [0, 100, '07'],
    ],
    'honors new and non-GST slabs and a leading-zero state code'
  );
  const [header, ...rows] = parseCSV(await getGstrCsvData(report));
  const slab = (row: string[]) => [
    row[header.indexOf('Rate')],
    row[header.indexOf('Taxable Value')],
  ];
  t.deepEqual(
    rows.map(slab),
    [
      ['40', '200'],
      ['0', '100'],
    ],
    'CSV preserves the taxable value at each slab'
  );

  await report.set('transferType', 'NR');
  const [, ...nilRated] = parseCSV(await getGstrCsvData(report));
  t.deepEqual(
    nilRated.map(slab),
    [['0', '100']],
    'nil-rated CSV includes the exempt line of a mixed invoice'
  );
});

closeTestFyo(fyo, __filename);
