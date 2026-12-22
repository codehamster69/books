import { DocValueMap } from 'fyo/core/types';
import { PurchaseInvoice } from 'models/regionalModels/in/PurchaseInvoice';
import { SalesInvoice } from 'models/regionalModels/in/SalesInvoice';
import { ModelNameEnum } from 'models/types';
import { DEFAULT_RCM_ACCOUNT } from 'regional/in/rcm';
import { getCmp08Data } from 'reports/GoodsAndServiceTax/cmp08';
import { getGstIssues } from 'reports/GoodsAndServiceTax/gstIssues';
import {
  getGSTR3BData,
  getGSTR3BJson,
} from 'reports/GoodsAndServiceTax/GSTR3B';
import {
  buildGstr1Json,
  getGstr1Data,
} from 'reports/GoodsAndServiceTax/gstr1Json';
import { buildGstr9Json, getGstr9Data } from 'reports/GoodsAndServiceTax/gstr9';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getEDocuments, getSelfInvoiceDocuments } from '../eDocuments';
import { buildEinvoice } from '../einvoiceJson';
import { buildEwayBillFile, transportProblems } from '../ewaybillJson';
import { generateEwbsOnline } from '../irpOnline';
import {
  getEInvoicePrintValues,
  getEInvoiceRecord,
  importIrpResults,
} from '../irpResponse';

/** Exports, SEZ, deemed exports and reverse charge, from bill to return. */
const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const from = '2026-12-01';
const to = '2026-12-31';
const companyGstin = '29AAAAA0000A1Z5'; // Karnataka

type Line = { item: string; quantity: number; rate: number };

async function address(name: string, values: DocValueMap) {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Address, {
      name,
      country: 'India',
      addressLine1: '1 Main Road',
      ...values,
    })
    .sync();
  return name;
}

async function newInvoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  items: Line[],
  { date = '2026-12-20', ...values }: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    // Changing the date later looks the item's price up again.
    date,
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
  });
  // As typed in the form: the party first, then the lines.
  await doc.set('party', party);
  for (const line of items) {
    await doc.append('items', {});
    const row = (doc.items as typeof doc[]).at(-1)!;
    await row.set('item', line.item);
    await row.set('quantity', line.quantity);
    await row.set('rate', fyo.pesa(line.rate));
  }
  for (const [key, value] of Object.entries(values)) {
    await doc.set(key, value);
  }
  return doc;
}

async function sale(party: string, items: Line[], values?: DocValueMap) {
  const doc = (await newInvoice(
    ModelNameEnum.SalesInvoice,
    party,
    items,
    values
  )) as SalesInvoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

async function purchase(party: string, items: Line[], values?: DocValueMap) {
  const doc = (await newInvoice(
    ModelNameEnum.PurchaseInvoice,
    party,
    items,
    values
  )) as PurchaseInvoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

async function ledger(name: string) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceName: name },
  });
  const totals: Record<string, number> = {};
  for (const { account, debit, credit } of rows) {
    const key = String(account);
    totals[key] = (totals[key] ?? 0) + Number(debit) - Number(credit);
  }
  return totals;
}

test('setup', async () => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({ gstin: companyGstin, companyName: 'Acme' });
  const print = await fyo.doc.getDoc(ModelNameEnum.PrintSettings);
  await print.setAndSync({
    address: await address('Office', {
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
    }),
  });
  for (const [name, rate, hsnCode, itemType] of [
    ['Widget', 1000, '8471', 'Product'],
    ['Consulting', 1000, '998313', 'Service'],
    ['Legal advice', 1000, '998212', 'Service'],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name,
        rate,
        hsnCode,
        itemType,
        tax: 'GST-18',
        for: 'Both',
      })
      .sync();
  }
  const us = await address('New York', {
    city: 'New York',
    state: 'New York',
    country: 'United States',
  });
  const mumbai = await address('Mumbai', {
    city: 'Mumbai',
    state: 'Maharashtra',
    postalCode: '400001',
  });
  const mysuru = await address('Mysuru', {
    city: 'Mysuru',
    state: 'Karnataka',
    postalCode: '570001',
  });
  for (const values of [
    { name: 'US buyer', role: 'Customer', gstType: 'Overseas', address: us },
    {
      name: 'SEZ unit',
      role: 'Customer',
      gstType: 'SEZ',
      gstin: '29BBBBB0000B1Z5',
      address: mysuru,
    },
    {
      name: 'Deemed buyer',
      role: 'Customer',
      gstType: 'Registered Regular',
      gstin: '27CCCCC0000C1Z5',
      address: mumbai,
    },
    {
      name: 'Composition buyer',
      role: 'Customer',
      gstType: 'Registered Composition',
      gstin: '27DDDDD0000D1Z5',
      address: mumbai,
    },
    {
      name: 'Advocate',
      role: 'Supplier',
      reverseCharge: true,
      address: mysuru,
    },
    {
      name: 'Mumbai advocate',
      role: 'Supplier',
      reverseCharge: true,
      address: mumbai,
    },
    {
      name: 'Transporter',
      role: 'Supplier',
      gstType: 'Registered Regular',
      gstin: '29EEEEE0000E1Z5',
      reverseCharge: true,
      address: mysuru,
    },
    {
      name: 'Regular supplier',
      role: 'Supplier',
      gstType: 'Registered Regular',
      gstin: '29FFFFF0000F1Z5',
      address: mysuru,
    },
    {
      name: 'US software',
      role: 'Supplier',
      gstType: 'Overseas',
      reverseCharge: true,
      address: us,
    },
  ]) {
    await fyo.doc.getNewDoc(ModelNameEnum.Party, values).sync();
  }
});

const names: Record<string, string> = {};

test('an export is under LUT unless unticked, and saving keeps the choice', async (t) => {
  const lut = await sale(
    'US buyer',
    [{ item: 'Widget', quantity: 1, rate: 1000 }],
    {
      shippingBillNo: '1234567',
      shippingBillDate: '2026-12-21',
      portCode: 'innsa1',
    }
  );
  names.lut = lut.name!;
  t.equal(lut.supplyType, 'Export');
  t.equal(!!lut.underLut, true);
  t.equal(lut.grandTotal!.float, 1000, 'no GST under an LUT');

  const paid = await sale(
    'US buyer',
    [{ item: 'Consulting', quantity: 2, rate: 1000 }],
    { underLut: false }
  );
  names.paid = paid.name!;
  t.equal(!!paid.underLut, false, 'stays unticked after saving');
  t.equal(paid.items![0].tax, 'IGST-18', 'exports carry IGST');
  t.equal(paid.grandTotal!.float, 2360);
  const [saved] = await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields: ['underLut'],
    filters: { name: paid.name! },
  });
  t.notOk(Number(saved.underLut), 'stored unticked');
});

test('SEZ, deemed export and composition sales', async (t) => {
  const sez = await sale(
    'SEZ unit',
    [{ item: 'Widget', quantity: 1, rate: 1000 }],
    { underLut: false }
  );
  names.sez = sez.name!;
  t.equal(sez.supplyType, 'SEZ');
  t.equal(sez.items![0].tax, 'IGST-18', 'IGST even within the state');

  const deemed = await sale(
    'Deemed buyer',
    [{ item: 'Widget', quantity: 1, rate: 1000 }],
    { supplyType: 'Deemed Export' }
  );
  names.deemed = deemed.name!;
  t.equal(deemed.grandTotal!.float, 1180);
  await sale('Composition buyer', [
    { item: 'Widget', quantity: 1, rate: 1000 },
  ]);
});

test('reverse charge owes the tax to the government, not the supplier', async (t) => {
  const bill = await purchase('Advocate', [
    { item: 'Legal advice', quantity: 1, rate: 1000 },
  ]);
  names.advocate = bill.name!;
  t.equal(!!bill.reverseCharge, true, 'from the supplier');
  t.equal(bill.grandTotal!.float, 1000);
  t.equal(bill.outstandingAmount!.float, 1000);
  const posted = await ledger(bill.name!);
  t.equal(posted.Creditors, -1000);
  t.equal(posted.CGST, 90);
  t.equal(posted.SGST, 90);
  t.equal(posted[DEFAULT_RCM_ACCOUNT], -180);
  t.equal(
    Object.values(posted).reduce((a, b) => a + b, 0),
    0,
    'debits equal credits'
  );

  const unticked = await purchase(
    'Mumbai advocate',
    [{ item: 'Legal advice', quantity: 1, rate: 100 }],
    { reverseCharge: false, date: '2026-10-05' }
  );
  t.equal(!!unticked.reverseCharge, false, 'stays unticked after saving');
  t.equal(unticked.grandTotal!.float, 118);

  const gta = await purchase('Transporter', [
    { item: 'Consulting', quantity: 1, rate: 2000 },
  ]);
  names.gta = gta.name!;
  const abroad = await purchase('US software', [
    { item: 'Consulting', quantity: 1, rate: 3000 },
  ]);
  names.abroad = abroad.name!;
  t.equal(abroad.items![0].tax, 'IGST-18', 'imports carry IGST');
  t.equal(abroad.grandTotal!.float, 3000);
  await purchase('Regular supplier', [
    { item: 'Widget', quantity: 1, rate: 500 },
  ]);
});

test('a reverse charge return reverses everything', async (t) => {
  const bill = await purchase('Mumbai advocate', [
    { item: 'Legal advice', quantity: 2, rate: 1000 },
  ]);
  names.returned = bill.name!;
  t.equal(bill.grandTotal!.float, 2000);
  const note = (await bill.getReturnDoc()) as PurchaseInvoice;
  await note.set('date', new Date('2026-12-22'));
  await note.sync();
  await note.submit();
  names.note = note.name!;
  t.equal(!!note.reverseCharge, true);
  t.equal(note.grandTotal!.float, -2000);
  const posted = await ledger(note.name!);
  t.equal(posted.Creditors, 2000);
  t.equal(posted.IGST, -360);
  t.equal(posted[DEFAULT_RCM_ACCOUNT], 360);
});

test('GSTR-3B', async (t) => {
  const data = await getGSTR3BData(fyo, from, to);
  const json = JSON.parse(getGSTR3BJson(data, companyGstin, to));
  t.deepEqual(json.sup_details.osup_det, {
    txval: 2000,
    iamt: 360,
    camt: 0,
    samt: 0,
    csamt: 0,
  });
  t.deepEqual(json.sup_details.osup_zero, {
    txval: 4000,
    iamt: 540,
    camt: 0,
    samt: 0,
    csamt: 0,
  });
  t.deepEqual(json.sup_details.osup_nil_exmp, { txval: 0 }, 'LUT is not nil');
  t.deepEqual(json.sup_details.isup_rev, {
    txval: 6000,
    iamt: 540,
    camt: 270,
    samt: 270,
    csamt: 0,
  });
  t.deepEqual(json.inter_sup.comp_details, [
    { pos: '27', txval: 1000, iamt: 180 },
  ]);
  t.deepEqual(json.itc_elg.itc_avl, [
    { ty: 'OTH', iamt: 0, camt: 45, samt: 45, csamt: 0 },
    { ty: 'IMPG', iamt: 0, camt: 0, samt: 0, csamt: 0 },
    { ty: 'IMPS', iamt: 540, camt: 0, samt: 0, csamt: 0 },
    { ty: 'ISRC', iamt: 0, camt: 270, samt: 270, csamt: 0 },
  ]);
});

test('GSTR-1', async (t) => {
  const data = await getGstr1Data(fyo, from, to);
  const json = buildGstr1Json(fyo, data, companyGstin, to) as any;
  t.deepEqual(json.exp, [
    {
      exp_typ: 'WOPAY',
      inv: [
        {
          inum: names.lut,
          idt: '20-12-2026',
          val: 1000,
          sbpcode: 'INNSA1',
          sbnum: '1234567',
          sbdt: '21-12-2026',
          itms: [{ txval: 1000, rt: 0, iamt: 0, csamt: 0 }],
        },
      ],
    },
    {
      exp_typ: 'WPAY',
      inv: [
        {
          inum: names.paid,
          idt: '20-12-2026',
          val: 2360,
          itms: [{ txval: 2000, rt: 18, iamt: 360, csamt: 0 }],
        },
      ],
    },
  ]);
  const types = Object.fromEntries(
    json.b2b.flatMap((row: any) =>
      row.inv.map((inv: any) => [inv.inum, inv.inv_typ])
    )
  );
  t.equal(types[names.sez], 'SEWP');
  t.equal(types[names.deemed], 'DE');
  t.notOk(json.nil, 'nothing nil rated');
  t.notOk(json.b2cs || json.b2cl, 'exports are not B2C supplies');
  const own = json.doc_issue.doc_det.find((row: any) => row.doc_num === 2);
  t.equal(
    own.docs.reduce((sum: number, row: any) => sum + row.totnum, 0),
    3
  );
});

test('GSTR-9 and CMP-08', async (t) => {
  const data = await getGstr9Data(fyo, 2026);
  const json = JSON.parse(buildGstr9Json(data, companyGstin));
  t.deepEqual(json.table4.exp, { txval: 2000, iamt: 360, csamt: 0 });
  t.deepEqual(json.table4.sez, { txval: 1000, iamt: 180, csamt: 0 });
  t.equal(json.table4.deemed.txval, 1000);
  t.equal(json.table4.rchrg.txval, 6000);
  t.equal(json.table5.zero_rtd.txval, 1000);
  t.equal(data.totalTurnover, 6000, 'our purchases are not turnover');
  t.equal(
    json.table6.supp_rchrg_unreg.find((r: any) => r.itc_typ === 'is').camt,
    90
  );
  t.equal(
    json.table6.supp_rchrg_reg.find((r: any) => r.itc_typ === 'is').camt,
    180
  );
  t.deepEqual(json.table6.ios, { iamt: 540, csamt: 0 });

  const cmp = await getCmp08Data(fyo, {
    fromDate: '2026-10-01',
    toDate: to,
    category: 'Trader',
  });
  t.equal(cmp.reverseCharge.txval, 6000);
  t.equal(cmp.total, cmp.cgst * 2 + 1080);
});

test('GST Check', async (t) => {
  const issues = await getGstIssues(fyo, '2026-10-01', to);
  t.deepEqual(
    issues.filter(
      (i) => i.level === 'Error' && /IGST|GST rate|GSTIN is/.test(i.problem)
    ),
    []
  );
  const reminder = issues.find((i) => /legal services/.test(i.problem));
  t.equal(reminder?.party, 'Mumbai advocate', 'reverse charge reminder');
  t.notOk(
    issues.some(
      (i) =>
        [names.lut, names.paid].includes(i.name ?? '') &&
        /shipping bill/.test(i.problem)
    ),
    'goods have the shipping bill and services need none'
  );
});

test('e-invoices for exports and SEZ', async (t) => {
  const docs = await getEDocuments(fyo, from, to);
  const get = (name: string) => docs.find((doc) => doc.name === name)!;
  t.deepEqual(
    docs.flatMap((doc) => doc.problems),
    []
  );

  const lut = buildEinvoice(get(names.lut));
  t.equal(lut.TranDtls.SupTyp, 'EXPWOP');
  t.equal(lut.BuyerDtls.Gstin, 'URP');
  t.equal(lut.BuyerDtls.Stcd, '96');
  t.equal(lut.BuyerDtls.Pos, '96');
  t.equal(lut.BuyerDtls.Pin, 999999);
  t.deepEqual(JSON.parse(JSON.stringify(lut)).ExpDtls, {
    ShipBNo: '1234567',
    ShipBDt: '21/12/2026',
    Port: 'INNSA1',
    CntCode: 'US',
  });
  t.equal(buildEinvoice(get(names.paid)).TranDtls.SupTyp, 'EXPWP');
  t.equal(buildEinvoice(get(names.sez)).TranDtls.SupTyp, 'SEZWP');
  t.equal(buildEinvoice(get(names.deemed)).TranDtls.SupTyp, 'DEXP');

  const transport = {
    mode: 6 as const,
    distanceKm: 0,
    vehicleNo: 'KA01AB1234',
  };
  t.deepEqual(transportProblems(transport), [
    'Rail, air and ship need the transport document number',
  ]);
  const file = JSON.parse(buildEwayBillFile(docs, transport));
  const bills = file.billLists.map((bill: any) => bill.docNo);
  t.notOk(bills.includes(names.lut), 'exports are left to the portal');
  t.ok(bills.includes(names.deemed));
  t.equal(file.billLists[0].transMode, 6, 'Metro Rail');
  const online = await generateEwbsOnline(
    fyo,
    [names.deemed],
    transport,
    () => {
      throw new Error('must not be called');
    }
  );
  t.match(online.skipped[0].reason, /Metro Rail/);
});

test('e-invoices for reverse charge purchases', async (t) => {
  const docs = await getSelfInvoiceDocuments(fyo, from, to);
  t.deepEqual(
    docs.map((doc) => doc.name).sort(),
    [names.advocate, names.abroad, names.returned, names.note].sort(),
    'not the registered transporter, who invoices us'
  );
  t.deepEqual(
    docs.flatMap((doc) => doc.problems),
    []
  );
  const get = (name: string) => docs.find((doc) => doc.name === name)!;

  const domestic = buildEinvoice(get(names.advocate));
  t.equal(domestic.TranDtls.SupTyp, 'RCMDOM');
  t.equal(domestic.TranDtls.RegRev, 'Y');
  t.equal(domestic.SellerDtls.Gstin, 'URP');
  t.equal(domestic.BuyerDtls.Gstin, companyGstin);
  t.equal(domestic.BuyerDtls.Pos, '29');
  t.equal(domestic.ValDtls.TotInvVal, 1180, 'with the tax');
  t.equal(domestic.ValDtls.RndOffAmt, 0);
  t.equal(domestic.ItemList[0].OrgCntry, undefined);

  const imported = buildEinvoice(get(names.abroad));
  t.equal(imported.TranDtls.SupTyp, 'RCMIMP');
  t.equal(imported.SellerDtls.Stcd, '96');
  t.equal(imported.SellerDtls.Pin, 999999);
  t.equal(imported.ItemList[0].OrgCntry, 'US');
  t.equal(imported.ItemList[0].IgstAmt, 540);

  const other = buildEinvoice(get(names.returned));
  t.equal(other.SellerDtls.Stcd, '27');
  t.equal(other.ValDtls.IgstVal, 360, 'supplier in another state');
  t.equal(buildEinvoice(get(names.note)).DocDtls.Typ, 'CRN');

  const early = await purchase(
    'Advocate',
    [{ item: 'Legal advice', quantity: 1, rate: 10 }],
    { date: '2026-11-05' }
  );
  const [old] = await getSelfInvoiceDocuments(fyo, '2026-11-01', '2026-11-30');
  t.equal(old.name, early.name);
  t.equal(old.problems.length, 1, 'the portal takes none before 15 December');
});

test('the IRN goes on the purchase bill, and 14-digit e-way bills fit', async (t) => {
  const base = {
    ackNo: '1',
    ackDate: '',
    signedQrCode: '',
    ewbDate: '',
    ewbValidTill: '',
    status: 'ACT',
    error: '',
  };
  const summary = await importIrpResults(fyo, [
    {
      ...base,
      docNo: names.advocate,
      irn: 'a'.repeat(64),
      ewbNo: '',
      sellerGstin: 'URP',
      totalValue: 1180,
    },
    {
      ...base,
      docNo: names.deemed,
      irn: 'b'.repeat(64),
      ewbNo: '12345678901234',
      sellerGstin: companyGstin,
      totalValue: 1180,
    },
  ]);
  t.deepEqual(summary.skipped, []);
  const own = await getEInvoicePrintValues(
    fyo,
    names.advocate,
    ModelNameEnum.PurchaseInvoice
  );
  t.equal(own?.irn, 'a'.repeat(64));
  t.equal(await getEInvoiceRecord(fyo, names.advocate), null);
  t.equal(
    (await getEInvoiceRecord(fyo, names.deemed))?.ewbNo,
    '12345678901234'
  );
});

closeTestFyo(fyo, __filename);
