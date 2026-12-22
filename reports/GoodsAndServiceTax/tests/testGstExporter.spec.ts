import { DocValueMap } from 'fyo/core/types';
import { Invoice, TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { parseCSV } from 'utils/csvParser';
import { GSTR1 } from '../GSTR1';
import { GSTR2 } from '../GSTR2';
import { GSTRRow } from '../types';
import { getGstrCsvData, getGstrJsonData } from '../gstExporter';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const customerGstin = '29AAAAA0000A1Z5';
const template = 'My GST 18';

const items = [
  { item: 'Pen', rate: 100, quantity: 1 },
  { item: 'Pen', rate: 100, quantity: 2 },
  { item: 'Paper', rate: 100, quantity: 1 },
];

async function submitInvoice(
  party: string,
  address?: string,
  values: DocValueMap = {}
) {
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
    items: items.map((item) => ({ ...item })),
    ...values,
  }) as Invoice;
  await invoice.sync();
  await invoice.submit();
  return invoice;
}

interface ExportedInvoice {
  inum: string;
  pos: string;
  itms: {
    num: number;
    itm_det: {
      rt: number;
      txval: number;
      camt: number;
      samt: number;
      iamt: number;
    };
  }[];
}

async function exportInvoice(source: Invoice) {
  await fyo.doc.getDoc(ModelNameEnum.SalesInvoice, source.name, {
    skipDocumentCache: true,
  });
  const report = new GSTR1(fyo);
  report.fromDate = '2026-04-01';
  report.toDate = '2026-04-30';
  await report.initialize();
  const data = JSON.parse(await getGstrJsonData(report)) as {
    b2b: { ctin: string; inv: ExportedInvoice[] }[];
  };
  const customer = data.b2b.find(({ ctin }) => ctin === customerGstin)!;
  return {
    invoice: customer.inv.find(({ inum }) => inum === source.name)!,
    report,
  };
}

function checkPostedTaxes(
  t: test.Test,
  source: Invoice,
  invoice: ExportedInvoice
) {
  const fields = { CGST: 'camt', SGST: 'samt', IGST: 'iamt' } as const;
  for (const account of ['CGST', 'SGST', 'IGST'] as const) {
    const posted = (source.taxes ?? [])
      .filter((row) => row.account === account)
      .reduce((sum, row) => sum.add(row.amount!), fyo.pesa(0));
    const exported = invoice.itms.reduce(
      (sum, { itm_det }) => sum.add(itm_det[fields[account]] ?? 0),
      fyo.pesa(0)
    );
    t.equal(
      exported.float,
      posted.float,
      `exported ${account} equals posted tax`
    );
  }
}

test('B2B export groups template details by rate in first appearance order', async (t) => {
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
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Paper', rate: 100, tax: 'GST-5' })
    .sync();
  const source = await submitInvoice('Karnataka customer');
  const { invoice, report } = await exportInvoice(source);
  t.equal(
    invoice.pos,
    '29',
    'customer GSTIN supplies the state when no address is set'
  );
  t.deepEqual(
    invoice.itms.map(({ num }) => num),
    [1, 2],
    'numbers the two rate groups'
  );
  t.deepEqual(
    invoice.itms.map(({ itm_det }) => [
      itm_det.rt,
      itm_det.txval,
      itm_det.camt,
      itm_det.samt,
    ]),
    [
      [18, 300, 27, 27],
      [5, 100, 2.5, 2.5],
    ],
    'combines repeated rates and preserves first appearance'
  );
  checkPostedTaxes(t, source, invoice);
  t.ok(
    (await getGstrCsvData(report)).includes('Karnataka'),
    'CSV uses the state name'
  );
});

test('B2B export prefers the billing address over the customer GSTIN', async (t) => {
  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Chattisgarh billing address',
    addressLine1: 'Main Road',
    city: 'Raipur',
    country: 'India',
    state: 'Chhattisgarh',
  });
  await address.sync();
  // Reproduce an address saved before the canonical spelling was introduced.
  await fyo.db.update(ModelNameEnum.Address, {
    name: address.name,
    state: 'Chattisgarh',
    pos: '',
  });
  await address.load();
  const { invoice } = await exportInvoice(
    await submitInvoice('Chattisgarh customer', address.name)
  );
  t.equal(
    invoice.pos,
    '22',
    'Chattisgarh billing address takes precedence over Karnataka GSTIN'
  );
});

test('taxable values respect the timing of invoice discounts', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('enableDiscounting', true);
  await settings.sync();
  for (const discountAfterTax of [false, true]) {
    const source = await submitInvoice(
      `Discount after tax ${discountAfterTax}`,
      undefined,
      {
        discountAfterTax,
        discountPercent: 10,
      }
    );
    const { invoice } = await exportInvoice(source);
    t.deepEqual(
      invoice.itms.map(({ itm_det }) => itm_det.txval),
      discountAfterTax ? [300, 100] : [270, 90],
      'only a before-tax discount reduces each rate group'
    );
    checkPostedTaxes(t, source, invoice);
  }
  const source = await submitInvoice('Fixed discounts', undefined, {
    items: [
      { ...items[1], setItemDiscountAmount: true, itemDiscountAmount: 25 },
      { ...items[2], itemDiscountPercent: 50 },
    ],
    setDiscountAmount: true,
    discountAmount: 20,
  });
  const { invoice } = await exportInvoice(source);
  t.deepEqual(
    invoice.itms.map(({ itm_det }) => itm_det.txval),
    [135, 45],
    'apportions a fixed invoice discount after the item discounts'
  );
  checkPostedTaxes(t, source, invoice);
});

test('B2B export keeps the full GST base and tax with an after-tax invoice discount', async (t) => {
  const source = await submitInvoice('After-tax discount sale', undefined, {
    items: [{ item: 'Pen', rate: 1000, quantity: 1, tax: 'GST-18' }],
    discountAfterTax: true,
    discountPercent: 10,
  });
  const { invoice } = await exportInvoice(source);
  t.deepEqual(
    invoice.itms.map(({ itm_det: { txval, camt, samt, iamt } }) => ({
      txval,
      camt,
      samt,
      iamt,
    })),
    [{ txval: 1000, camt: 90, samt: 90, iamt: 0 }]
  );
  checkPostedTaxes(t, source, invoice);
});

test('B2CL groups repeated IGST rates on a large interstate invoice', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', customerGstin);
  await settings.sync();
  for (const rate of [18, 5]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name: `Interstate ${rate}`,
        rate: 100000,
        tax: `IGST-${rate}`,
      })
      .sync();
  }
  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Mumbai address',
    city: 'Mumbai',
    addressLine1: 'Main Road',
    state: 'Maharashtra',
    country: 'India',
  });
  await address.sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Mumbai consumer',
      address: address.name,
    })
    .sync();
  const source = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Mumbai consumer',
    account: 'Debtors',
    date: '2026-04-15',
    items: [18, 18, 5].map((rate) => ({
      item: `Interstate ${rate}`,
      quantity: 1,
      rate: 100000,
    })),
  }) as Invoice;
  await source.sync();
  await source.submit();
  const report = new GSTR1(fyo);
  report.fromDate = '2026-04-01';
  report.toDate = '2026-04-30';
  report.transferType = 'B2CL';
  await report.initialize();
  const { b2cl } = JSON.parse(await getGstrJsonData(report)) as {
    b2cl: { pos: string; inv: ExportedInvoice[] }[];
  };
  const invoice = b2cl
    .find(({ pos }) => pos === '27')!
    .inv.find(({ inum }) => inum === source.name)!;
  t.deepEqual(
    invoice.itms.map(({ num, itm_det: { rt, txval, iamt } }) => [
      num,
      rt,
      txval,
      iamt,
    ]),
    [
      [1, 18, 200000, 36000],
      [2, 5, 100000, 5000],
    ]
  );
  checkPostedTaxes(t, source, invoice);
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

test('GSTR-1 and GSTR-2 match document calculations for 50 varied invoices without individual reads', async (t) => {
  const zero = fyo.pesa(0);
  for (const report of [new GSTR1(fyo), new GSTR2(fyo)]) {
    const expectedRows: GSTRRow[] = [];
    const expectedItems = new Map<string, number[]>();
    for (let i = 0; i < 25; i++) {
      const name = `${report.schemaName}-sample-${i}`;
      const item = i % 2 ? 'Pen' : 'Paper';
      const gstRate = i % 2 ? 18 : 5;
      const isReturn = i > 0 && i % 7 === 0;
      const unitRate = fyo.pesa(`${20 + i}.47`);
      const quantity = isReturn ? -2 : 2;
      const amount = unitRate.mul(quantity);
      const tax = amount.percent(gstRate / 2).clip();
      const party = i % 3 ? 'Karnataka customer' : 'Chattisgarh customer';

      const fixture = fyo.doc.getNewDoc(
        report.schemaName,
        {
          name,
          party,
          numberSeries: report.gstrType === 'GSTR-1' ? 'SINV-' : 'PINV-',
          account: report.gstrType === 'GSTR-1' ? 'Debtors' : 'Creditors',
          created: '2026-06-15',
          modified: '2026-06-15',
          createdBy: 'test',
          modifiedBy: 'test',
          submitted: true,
          cancelled: false,
          date: '2026-06-15',
          returnAgainst: isReturn ? `${report.schemaName}-sample-0` : null,
          discountAfterTax: i % 3 === 1,
          setDiscountAmount: i % 2 === 1,
          discountAmount: '0.31',
          discountPercent: 3.7,
          netTotal: amount,
          grandTotal: amount.add(tax).add(tax),
          items: [
            {
              item,
              rate: unitRate,
              quantity,
              amount,
              transferQuantity: quantity,
              unitConversionFactor: 1,
              account: 'Sales',
              tax: i % 2 ? template : 'GST-5',
              setItemDiscountAmount: i % 3 === 0,
              itemDiscountAmount: '0.13',
              itemDiscountPercent: 6.5,
            },
          ],
          taxes: ['CGST', 'SGST'].map((account) => ({
            account,
            rate: gstRate / 2,
            amount: tax,
          })),
        },
        false
      );
      await fyo.db.insert(report.schemaName, fixture.getValidDict(false, true));
      // Independent oracle: load the saved document and its computed fields.
      const invoice = (await fyo.doc.getDoc(
        report.schemaName,
        name
      )) as Invoice;
      const line = invoice.items![0];
      const discount = invoice.discountAfterTax
        ? zero
        : invoice.getInvoiceDiscountAmount();
      const taxable = invoice
        .getItemTaxableAmount(line)
        .sub(isReturn ? discount.abs().neg() : discount);
      const [cgst, sgst] = invoice.taxes!;
      expectedItems.set(name, [
        gstRate,
        taxable.float,
        cgst.amount!.float,
        sgst.amount!.float,
      ]);
      expectedRows.push({
        gstin: customerGstin,
        partyName: party,
        docName: name,
        invNo: name,
        invDate: invoice.date!,
        place: i % 3 ? 'Karnataka' : 'Chhattisgarh',
        inState: false,
        supplyType: 'Regular',
        reverseCharge: 'N',
        invAmt: invoice.grandTotal!.float,
        taxVal: taxable.float,
        rate: cgst.rate! + sgst.rate!,
        cgstAmt: cgst.amount!.float,
        sgstAmt: sgst.amount!.float,
      });
      fyo.doc.removeFromCache(report.schemaName, name);
    }
    let documentReads = 0;
    const countRead = () => documentReads++;
    fyo.db.observer.on(`get:${report.schemaName}`, countRead);
    report.fromDate = '2026-06-01';
    report.toDate = '2026-06-30';
    await report.initialize();
    const { b2b } = JSON.parse(await getGstrJsonData(report)) as {
      b2b: { ctin: string; inv: ExportedInvoice[] }[];
    };
    fyo.db.observer.off(`get:${report.schemaName}`, countRead);
    t.equal(
      documentReads,
      0,
      'report and export avoid individual invoice reads'
    );
    const byInvoice = (a: GSTRRow, b: GSTRRow) =>
      a.invNo.localeCompare(b.invNo);
    t.deepEqual(
      report.gstrRows!.slice().sort(byInvoice),
      expectedRows.sort(byInvoice),
      'summary row fields equal the saved invoice and posted taxes'
    );
    t.equal(b2b[0].inv.length, expectedItems.size);
    for (const { inum, itms } of b2b[0].inv) {
      t.deepEqual(
        itms.map(({ itm_det: d }) => [d.rt, d.txval, d.camt, d.samt]),
        [expectedItems.get(inum)],
        inum
      );
    }
  }
});

closeTestFyo(fyo, __filename);
