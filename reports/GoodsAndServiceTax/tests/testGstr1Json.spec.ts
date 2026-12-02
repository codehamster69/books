import Ajv from 'ajv';
import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import schema from 'regional/in/gst-rules/schema/gstr1.schema.json';
import { getB2clThreshold } from 'regional/in/gst-rules';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { buildGstr1Json, getGstr1Data } from '../gstr1Json';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1Z5'; // Karnataka
const buyerGstin = '29BBBBB0000B1Z5';

async function sale(
  party: string,
  items: { item: string; quantity: number; rate: number; tax?: string }[],
  date = '2026-04-15'
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party,
    date,
    account: 'Debtors',
    items,
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

async function creditNote(original: Invoice, date = '2026-04-25') {
  const note = await original.getReturnDoc();
  if (!note) {
    throw new Error(`no return document for ${original.name!}`);
  }
  await note.set('date', date);
  await note.sync();
  await note.submit();
  return note;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let json: Json = {};
let warnings: string[] = [];
const names: Record<string, string> = {};

test('setup a month of sales', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', companyGstin);
  await settings.sync();

  const items: [string, number, string | undefined, string, string][] = [
    ['Widget', 1000, 'GST-18', '8471', 'Unit'],
    ['Gadget', 100, 'GST-5', '9403', 'Kg'],
    ['Rice', 300, 'GST-0', '1006', 'Kg'],
    ['Milk', 40, 'Exempt-GST-0', '0401', 'Unit'],
    ['Consulting', 5000, 'GST-18', '998311', 'Hour'],
  ];
  for (const [name, rate, tax, hsnCode, unit] of items) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name,
        rate,
        tax,
        hsnCode,
        unit,
        for: 'Both',
      })
      .sync();
  }

  const delhi = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Delhi address',
    addressLine1: 'CP',
    city: 'New Delhi',
    state: 'Delhi',
    country: 'India',
  });
  await delhi.sync();

  for (const [name, values] of [
    ['Registered buyer', { gstin: buyerGstin, gstType: 'Registered Regular' }],
    ['Delhi consumer', { address: delhi.name }],
    ['Walk-in', {}],
  ] as [string, DocValueMap][]) {
    await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, ...values }).sync();
  }

  const b2b = await sale('Registered buyer', [
    { item: 'Widget', quantity: 2, rate: 1000 },
    { item: 'Gadget', quantity: 10, rate: 100 },
    { item: 'Rice', quantity: 1, rate: 300 },
  ]);
  const b2cl = await sale('Delhi consumer', [
    { item: 'Widget', quantity: 100, rate: 1500, tax: 'IGST-18' },
  ]);
  await sale('Walk-in', [
    { item: 'Widget', quantity: 1, rate: 500 },
    { item: 'Milk', quantity: 1, rate: 40 },
  ]);
  await sale('Delhi consumer', [
    { item: 'Gadget', quantity: 2, rate: 100, tax: 'IGST-5' },
  ]);
  await sale('Registered buyer', [
    { item: 'Consulting', quantity: 1, rate: 5000 },
  ]);
  const toReturnB2b = await sale('Registered buyer', [
    { item: 'Widget', quantity: 1, rate: 1000 },
  ]);
  const toReturnB2cl = await sale('Delhi consumer', [
    { item: 'Widget', quantity: 80, rate: 1500, tax: 'IGST-18' },
  ]);
  const cancelled = await sale('Walk-in', [
    { item: 'Widget', quantity: 1, rate: 100 },
  ]);
  await cancelled.cancel();
  // Outside the month: must not appear
  await sale(
    'Walk-in',
    [{ item: 'Widget', quantity: 1, rate: 999 }],
    '2026-05-02'
  );

  names.b2b = b2b.name!;
  names.b2cl = b2cl.name!;
  names.cdnr = (await creditNote(toReturnB2b)).name!;
  const b2clNote = await creditNote(toReturnB2cl);
  names.cdnur = b2clNote.name!;
  t.equal(
    b2clNote.grandTotal?.round(2),
    toReturnB2cl.grandTotal?.neg().round(2),
    'a full credit note reverses the invoice at its own rate'
  );

  const data = await getGstr1Data(fyo, '2026-04-01', '2026-04-30');
  warnings = data.warnings;
  json = buildGstr1Json(fyo, data, companyGstin, '2026-04-30');
  t.equal(json.fp, '042026', 'filing period');
  t.deepEqual(warnings, [], 'no warnings: every item has an HSN');
});

test('GSTR-1 JSON matches the schema', (t) => {
  const ajv = new Ajv({ allErrors: true, multipleOfPrecision: 6 });
  const valid = ajv.validate(schema, json);
  t.ok(valid, ajv.errorsText(ajv.errors));
  t.end();
});

test('b2b groups by rate and leaves nil lines out', (t) => {
  t.equal(json.b2b.length, 1, 'one registered buyer');
  t.equal(json.b2b[0].ctin, buyerGstin);
  const inv = json.b2b[0].inv.find((i: Json) => i.inum === names.b2b);
  t.equal(inv.val, 3710, 'invoice value includes the nil-rated line');
  t.equal(inv.pos, '29');
  t.deepEqual(
    inv.itms.map((i: Json) => i.itm_det),
    [
      { rt: 5, txval: 1000, iamt: 0, camt: 25, samt: 25, csamt: 0 },
      { rt: 18, txval: 2000, iamt: 0, camt: 180, samt: 180, csamt: 0 },
    ]
  );
  t.equal(json.b2b[0].inv.length, 3, 'credit-noted sale stays in b2b');
  t.end();
});

test('b2cl only above the limit, by state', (t) => {
  t.equal(getB2clThreshold('2024-07-31'), '250000', 'old limit');
  t.equal(getB2clThreshold('2024-08-01'), '100000', 'limit from Aug 2024');
  t.equal(json.b2cl.length, 1);
  t.equal(json.b2cl[0].pos, '07');
  t.deepEqual(
    json.b2cl[0].inv.map((i: Json) => [i.val, i.itms[0].itm_det]),
    [
      [141600, { rt: 18, txval: 120000, iamt: 21600, csamt: 0 }],
      [177000, { rt: 18, txval: 150000, iamt: 27000, csamt: 0 }],
    ]
  );
  t.end();
});

test('b2cs aggregates by supply type, state and rate', (t) => {
  t.deepEqual(json.b2cs, [
    {
      sply_ty: 'INTER',
      pos: '07',
      typ: 'OE',
      rt: 5,
      txval: 200,
      iamt: 10,
      csamt: 0,
    },
    {
      sply_ty: 'INTRA',
      pos: '29',
      typ: 'OE',
      rt: 18,
      txval: 500,
      camt: 45,
      samt: 45,
      csamt: 0,
    },
  ]);
  t.end();
});

test('credit notes go to cdnr and cdnur', (t) => {
  const nt = json.cdnr[0].nt[0];
  t.equal(json.cdnr[0].ctin, buyerGstin);
  t.equal(nt.nt_num, names.cdnr);
  t.equal(nt.nt_dt, '25-04-2026');
  t.equal(nt.val, 1180);
  t.deepEqual(nt.itms[0].itm_det, {
    rt: 18,
    txval: 1000,
    iamt: 0,
    camt: 90,
    samt: 90,
    csamt: 0,
  });

  t.equal(json.cdnur.length, 1, 'only the B2CL credit note');
  t.equal(json.cdnur[0].typ, 'B2CL');
  t.equal(json.cdnur[0].nt_num, names.cdnur);
  t.equal(json.cdnur[0].val, 141600);
  t.deepEqual(json.cdnur[0].itms[0].itm_det, {
    rt: 18,
    txval: 120000,
    iamt: 21600,
    csamt: 0,
  });
  t.end();
});

test('nil, exempt and HSN summary', (t) => {
  t.deepEqual(json.nil.inv, [
    { sply_ty: 'INTRAB2B', nil_amt: 300, expt_amt: 0, ngsup_amt: 0 },
    { sply_ty: 'INTRAB2C', nil_amt: 0, expt_amt: 40, ngsup_amt: 0 },
  ]);

  const row = (r: Json) => [
    r.hsn_sc,
    r.uqc,
    r.qty,
    r.rt,
    r.txval,
    r.iamt,
    r.camt,
    r.samt,
  ];
  t.deepEqual(json.hsn.hsn_b2b.map(row), [
    ['1006', 'KGS', 1, 0, 300, 0, 0, 0],
    ['8471', 'UNT', 2, 18, 2000, 0, 180, 180],
    ['9403', 'KGS', 10, 5, 1000, 0, 25, 25],
    ['998311', 'NA', 0, 18, 5000, 0, 450, 450],
  ]);
  t.deepEqual(json.hsn.hsn_b2c.map(row), [
    ['0401', 'UNT', 1, 0, 40, 0, 0, 0],
    ['8471', 'UNT', 101, 18, 150500, 27000, 45, 45],
    ['9403', 'KGS', 2, 5, 200, 10, 0, 0],
  ]);
  t.end();
});

test('document summary counts cancelled invoices', (t) => {
  const [invoices, notes] = json.doc_issue.doc_det;
  t.equal(invoices.doc_num, 1);
  t.deepEqual(
    [
      invoices.docs[0].totnum,
      invoices.docs[0].cancel,
      invoices.docs[0].net_issue,
    ],
    [8, 1, 7]
  );
  t.equal(notes.doc_num, 5);
  t.equal(notes.docs[0].net_issue, 2);
  t.end();
});

test('sections reconcile to the sales register', async (t) => {
  const sum = (rows: Json[], pick: (r: Json) => number[]) =>
    rows.flatMap(pick).reduce((a, b) => a + b, 0);
  const itemTx = (inv: Json) => inv.itms.map((i: Json) => i.itm_det.txval);
  const sections =
    sum(json.b2b, (c) => c.inv.flatMap(itemTx)) +
    sum(json.b2cl, (s) => s.inv.flatMap(itemTx)) +
    sum(json.b2cs, (r) => [r.txval]) -
    sum(json.cdnr, (c) => c.nt.flatMap(itemTx)) -
    sum(json.cdnur, itemTx) +
    sum(json.nil.inv, (r) => [r.nil_amt, r.expt_amt, r.ngsup_amt]);

  const register = await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields: ['netTotal'],
    filters: {
      date: ['<=', '2026-04-30', '>=', '2026-04-01'],
      submitted: true,
      cancelled: false,
    },
  });
  const total = register.reduce(
    (acc, r) => acc.add(fyo.pesa(r.netTotal as string)),
    fyo.pesa(0)
  );
  t.equal(sections.toFixed(2), total.round(2), 'taxable values reconcile');
  t.equal(total.round(2), '159040.00');
});

closeTestFyo(fyo, __filename);
