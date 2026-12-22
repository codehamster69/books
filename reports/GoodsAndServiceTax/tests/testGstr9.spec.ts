import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getCmp08Data, getCmp08Quarter } from '../cmp08';
import { buildGstr9Json, getGstr9Data, sumItc } from '../gstr9';

/**
 * GSTR-9 from a year of books: B2B and B2C supplies, credit notes, nil
 * rated, ITC split into inputs, capital goods and services, tax payable
 * and the HSN summary. CMP-08: the flat composition rate on a quarter's
 * turnover.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1Z5';

async function invoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  items: { item: string; quantity: number; rate: number }[],
  values: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party,
    date: '2025-06-15',
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    items,
    ...values,
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

test('setup', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('gstin', companyGstin);
  for (const [name, rate, tax, extra] of [
    ['Widget', 100, 'GST-18', { hsnCode: '84713010' }],
    ['Rice', 50, undefined, { hsnCode: '1006' }],
    ['Repairs', 1000, 'GST-18', { itemType: 'Service', hsnCode: '998713' }],
    [
      'Lathe',
      10000,
      'GST-18',
      { expenseAccount: 'Capital Equipments', hsnCode: '8458' },
    ],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { name, rate, tax, for: 'Both', ...extra })
      .sync();
  }
  for (const [name, gstin] of [
    ['Buyer', '29BBBBB0000B1Z5'],
    ['Walk-in', ''],
    ['Supplier', '29CCCCC0000C1Z5'],
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, {
        name,
        ...(gstin ? { gstin, gstType: 'Registered Regular' } : {}),
      })
      .sync();
  }
  t.pass();
});

test('GSTR-9 tables from a year of books', async (t) => {
  const b2b = await invoice(ModelNameEnum.SalesInvoice, 'Buyer', [
    { item: 'Widget', quantity: 10, rate: 100 },
  ]);
  await invoice(ModelNameEnum.SalesInvoice, 'Walk-in', [
    { item: 'Widget', quantity: 2, rate: 100 },
    { item: 'Rice', quantity: 4, rate: 50 },
  ]);
  const note = (await b2b.getReturnDoc()) as Invoice;
  await note.set('date', '2025-07-01');
  await note.items![0].set('quantity', -3);
  await note.sync();
  await note.submit();
  // Next year: not in 2025-26
  await invoice(
    ModelNameEnum.SalesInvoice,
    'Buyer',
    [{ item: 'Widget', quantity: 1, rate: 100 }],
    { date: '2026-04-02' }
  );

  await invoice(ModelNameEnum.PurchaseInvoice, 'Supplier', [
    { item: 'Widget', quantity: 5, rate: 100 },
    { item: 'Repairs', quantity: 1, rate: 1000 },
    { item: 'Lathe', quantity: 1, rate: 10000 },
  ]);
  await invoice(ModelNameEnum.PurchaseInvoice, 'Walk-in', [
    { item: 'Widget', quantity: 1, rate: 100 },
  ]);

  const data = await getGstr9Data(fyo, 2025);
  const heads = (a: { txval: number; camt: number; samt: number }) => [
    a.txval,
    a.camt,
    a.samt,
  ];
  t.deepEqual(heads(data.table4.b2b), [1000, 90, 90], '4B');
  t.deepEqual(heads(data.table4.b2c), [200, 18, 18], '4A');
  t.deepEqual(heads(data.table4.crNotes), [300, 27, 27], '4I as positive');
  t.deepEqual(heads(data.taxableTurnover), [900, 81, 81], '4N net');
  t.equal(data.table5.nil.txval, 200, '5E nil rated rice');
  t.equal(data.totalTurnover, 1100, '5N');
  t.deepEqual(
    [data.itc.ip.camt, data.itc.cg.camt, data.itc.is.camt],
    [45, 900, 90],
    '6B split: inputs, capital goods, services; none from unregistered'
  );
  t.equal(sumItc(data.itc).samt, 1035);
  t.deepEqual(
    data.hsnOutward.map((r) => [r.hsn, r.rate, r.qty, r.txval]),
    [
      ['1006', 0, 4, 200],
      ['84713010', 18, 9, 900],
    ],
    'HSN summary net of the credit note'
  );

  const json = JSON.parse(buildGstr9Json(data, companyGstin));
  t.equal(json.fp, '032026', 'period is March of the year end');
  t.equal(json.table4.b2b.txval, 1000);
  t.equal(json.table4.cr_nt.camt, 27);
  t.equal(json.table5.nil.txval, 200);
  t.deepEqual(
    json.table6.supp_non_rchrg.map((r: { itc_typ: string }) => r.itc_typ),
    ['ip', 'cg', 'is']
  );
  t.equal(json.table9.camt.txpyble, 81, 'tax payable');
  t.equal(json.table17.items[1].hsn_sc, '84713010');
  // GSTN save schema (additionalProperties false, items minItems 1).
  t.deepEqual(
    Object.keys(json.table4.exp).sort(),
    ['csamt', 'iamt', 'txval'],
    'exports carry IGST only'
  );
  t.deepEqual(Object.keys(json.table4.sez).sort(), ['csamt', 'iamt', 'txval']);
  const service = JSON.parse(
    buildGstr9Json(
      {
        ...data,
        hsnOutward: [{ ...data.hsnOutward[1], hsn: '998314' }],
        hsnInward: [],
      },
      companyGstin
    )
  );
  t.notOk(
    'uqc' in service.table17.items[0] || 'qty' in service.table17.items[0],
    'service codes have no unit or quantity'
  );
  t.notOk('table18' in service, 'an empty HSN table is left out');
  // GSTN offline tool v2.2: no differential-rate flag from FY 2024-25.
  t.notOk('isconcesstional' in json.table17.items[0], 'FY 2025-26: no flag');
  const fy2023 = JSON.parse(
    buildGstr9Json({ ...data, year: 2023 }, companyGstin)
  );
  t.equal(fy2023.table17.items[0].isconcesstional, 'N', 'FY 2023-24 keeps it');
});

test('CMP-08 composition tax on a quarter', async (t) => {
  t.deepEqual(getCmp08Quarter(2025, 1), {
    fromDate: '2025-04-01',
    toDate: '2025-06-30',
  });
  t.deepEqual(getCmp08Quarter(2025, 4), {
    fromDate: '2026-01-01',
    toDate: '2026-03-31',
  });
  const quarter = getCmp08Quarter(2025, 1);
  const maker = await getCmp08Data(fyo, {
    ...quarter,
    category: 'Manufacturer',
  });
  // Q1 sales: 1000 + 200 + 200 (rice, no tax template counts as taxable)
  t.equal(maker.outward, 1400);
  t.deepEqual([maker.cgst, maker.sgst, maker.total], [7, 7, 14], '1% split');
  const cafe = await getCmp08Data(fyo, { ...quarter, category: 'Restaurant' });
  t.equal(cafe.total, 70, '5%');
});

closeTestFyo(fyo, __filename);
