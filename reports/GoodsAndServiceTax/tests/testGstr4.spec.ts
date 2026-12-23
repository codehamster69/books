import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { buildGstr4Json, getGstr4Data } from '../gstr4';

/**
 * GSTR-4 for a composition trader (29) with every kind of purchase, a sales
 * return, a purchase return and an exempt item, then the same books as a
 * restaurant. All figures are worked out by hand.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const gstin = '29AAAAA0000A1Z5';
type Line = [string, number, number, string?];

async function invoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  lines: Line[],
  values: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party,
    date: '2025-06-15',
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    ...values,
  }) as Invoice;
  for (const [item, quantity, rate, tax] of lines) {
    await doc.append('items', { item, quantity, rate });
    const row = doc.items![doc.items!.length - 1];
    await row.set('quantity', quantity);
    await row.set('rate', fyo.pesa(rate));
    await row.set('tax', tax ?? '');
  }
  await doc.sync();
  await doc.submit();
  return doc;
}

/** Returns `quantity` of the first line only. */
async function giveBack(original: Invoice, quantity: number, date: string) {
  const note = (await original.getReturnDoc()) as Invoice;
  await note.set('date', date);
  note.items!.splice(1);
  await note.items![0].set('quantity', -quantity);
  await note.sync();
  await note.submit();
}

const sale = (lines: Line[], date: string) =>
  invoice(ModelNameEnum.SalesInvoice, 'Walk-in', lines, { date });
const purchase = (party: string, lines: Line[], values: DocValueMap = {}) =>
  invoice(ModelNameEnum.PurchaseInvoice, party, lines, values);
const rcm = { reverseCharge: true };

async function setCategory(category: string) {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('compositionCategory', category);
}

let goods: Invoice;

test('setup', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('gstin', gstin);
  await setCategory('Trader');
  for (const [name, itemType, hsnCode] of [
    ['Widget', 'Product', '84713010'],
    ['Milk', 'Product', '0401'],
    ['Legal', 'Service', '998211'],
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name,
        itemType,
        hsnCode,
        rate: 100,
        for: 'Both',
      })
      .sync();
  }
  const registered = (value: string) => ({
    gstin: value,
    gstType: 'Registered Regular',
  });
  for (const [name, values] of [
    ['Walk-in', {}],
    ['Local', registered('29CCCCC0000C1Z5')],
    ['Mumbai', registered('27DDDDD0000D1Z5')],
    ['Lawyer', registered('29EEEEE0000E1Z5')],
    ['Farmer', { pan: 'ABCPE1234F' }],
    ['Cart', {}],
    ['Porter', {}],
    ['Abroad', { gstType: 'Overseas' }],
  ] as [string, DocValueMap][]) {
    await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, ...values }).sync();
  }

  const first = await sale(
    [
      ['Widget', 10, 100],
      ['Milk', 3, 100, 'Exempt-GST-0'],
    ],
    '2025-06-15'
  );
  await giveBack(first, 2, '2025-07-10');
  await sale([['Widget', 100, 100]], '2025-11-05');

  goods = await purchase('Local', [
    ['Widget', 10, 100, 'GST-18'],
    ['Milk', 2, 100, 'Exempt-GST-0'],
  ]);
  await giveBack(goods, 2, '2025-08-01');
  await purchase('Mumbai', [['Widget', 20, 100, 'IGST-5']]);
  await purchase('Lawyer', [['Legal', 1, 1000, 'GST-18']], rcm);
  await purchase('Farmer', [['Widget', 5, 100]]);
  await purchase('Cart', [['Widget', 1, 100]]);
  await purchase('Porter', [['Widget', 1, 50]]);
  await purchase('Porter', [['Legal', 1, 400, 'GST-5']], rcm);
  await purchase('Abroad', [['Legal', 1, 3000, 'IGST-18']], rcm);
  t.pass();
});

const item = (txval: number, rt: number, iamt = 0, camt = 0, samt = 0) => ({
  txval,
  rt,
  iamt,
  camt,
  samt,
  csamt: 0,
});

test('GSTR-4 of a trader', async (t) => {
  const asked = await getGstr4Data(fyo, 2025);
  t.equal(asked.blockers.length, 1, 'sales with no GST rate are asked about');
  t.match(asked.blockers[0], /3 bills/);
  t.equal(asked.cmp08.cgst, 54, 'taxable until chosen');
  const exempt = await getGstr4Data(fyo, 2025, 'exempt');
  t.deepEqual(exempt.blockers, []);
  t.deepEqual([exempt.cmp08.outward, exempt.cmp08.cgst], [11100, 0]);

  const data = await getGstr4Data(fyo, 2025, 'taxable');
  t.deepEqual(data.blockers, []);
  t.deepEqual(data.notes, []);
  t.deepEqual(
    [data.cmp08.outward, data.cmp08.cgst, data.cmp08.sgst],
    [11100, 54, 54],
    'Table 5: 1% of the taxable 10,800'
  );
  t.deepEqual(data.cmp08.reverseCharge, {
    txval: 4400,
    iamt: 540,
    camt: 100,
    samt: 100,
    csamt: 0,
  });
  t.deepEqual(
    data.outward.filter((row) => row.txval),
    [
      { rt: 0, txval: 300, camt: 0, samt: 0 },
      { rt: 1, txval: 10800, camt: 54, samt: 54 },
    ],
    'Table 6 outward: exempt at 0%, tax agrees with CMP-08'
  );
  t.deepEqual(data.inward, [
    item(400, 5, 0, 10, 10),
    item(4000, 18, 540, 90, 90),
  ]);

  t.deepEqual(JSON.parse(buildGstr4Json(data, gstin)), {
    gstin,
    fp: '032026',
    version: '4.2',
    b2bor: [
      { ctin: '27DDDDD0000D1Z5', pos: '29', itms: [item(2000, 5, 100)] },
      {
        ctin: '29CCCCC0000C1Z5',
        pos: '29',
        itms: [item(200, 0), item(800, 18, 0, 72, 72)],
      },
    ],
    b2br: [
      {
        ctin: '29EEEEE0000E1Z5',
        pos: '29',
        itms: [item(1000, 18, 0, 90, 90)],
      },
    ],
    b2bur: [
      { rchrg: 'N', pos: '29', itms: [item(150, 0)] },
      { cpan: 'ABCPE1234F', rchrg: 'N', pos: '29', itms: [item(500, 0)] },
      {
        rchrg: 'Y',
        pos: '29',
        sply_ty: 'INTRA',
        itms: [item(400, 5, 0, 10, 10)],
      },
    ],
    imps: [{ pos: '29', itms: [{ txval: 3000, rt: 18, iamt: 540, csamt: 0 }] }],
    outsupply: [
      { rt: 0, txval: 300 },
      { rt: 1, txval: 10800 },
      { rt: 2, txval: 0 },
      { rt: 5, txval: 0 },
      { rt: 6, txval: 0 },
      { rt: 40, txval: 0 },
    ],
  });
});

test('GSTR-4 of a restaurant taxes all its turnover at 5%', async (t) => {
  await setCategory('Restaurant');
  const data = await getGstr4Data(fyo, 2025);
  t.deepEqual(
    data.outward.filter((row) => row.txval),
    [{ rt: 5, txval: 11100, camt: 277.5, samt: 277.5 }]
  );
  t.deepEqual([data.cmp08.cgst, data.cmp08.sgst], [277.5, 277.5]);
  t.deepEqual(data.notes, []);
});

test('minus figures, and what the tool refuses', async (t) => {
  await giveBack(goods, 1, '2026-04-05');
  let data = await getGstr4Data(fyo, 2026);
  t.deepEqual(data.b2bor[0].itms, [item(-100, 18, 0, -9, -9)]);
  t.equal(data.notes.length, 1, 'minus figures are pointed out');
  t.deepEqual(data.blockers, []);
  const json = JSON.parse(buildGstr4Json(data, gstin));
  t.notOk('b2br' in json || 'b2bur' in json || 'imps' in json);

  await purchase('Porter', [['Legal', 1, 100, 'IGST-5']], {
    ...rcm,
    date: '2025-09-01',
  });
  data = await getGstr4Data(fyo, 2025);
  t.equal(data.blockers.length, 1, 'no PAN: within and outside the state');
});

closeTestFyo(fyo, __filename);
