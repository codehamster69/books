import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { SalesInvoice } from 'models/regionalModels/in/SalesInvoice';
import { getEDocuments } from 'regional/in/edocs/eDocuments';
import { getTcsCollections } from 'reports/TcsCollections/TcsCollections';
import { buildEinvoice } from 'regional/in/edocs/einvoiceJson';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { computeTcs, getTcsRate, getTcsSection, getTcsSections } from '..';

/**
 * TCS on sales under section 394(1): the rate from the goods, a higher rate
 * without the buyer's PAN, the 10 lakh threshold for motor vehicles, the
 * tax added to the bill and owed to the government, reversed by returns,
 * and shown to the IRP as other charges on the e-invoice.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const date = '2026-05-10';

test('rules: codes, rates and threshold', (t) => {
  const scrap = getTcsSection('scrap', date)!;
  t.equal(scrap.collectionCode, '1073', 'scrap code from Annexure 2');
  t.equal(getTcsRate(scrap, 'ABCDE1234F'), 2, 'scrap at 2% with PAN');
  t.equal(getTcsRate(scrap, ''), 5, 'without PAN: 5% (more than twice 2%)');
  const car = getTcsSection('motorVehicle', date)!;
  t.equal(getTcsRate(car, ''), 5, 'car without PAN: 5%');
  t.deepEqual(
    computeTcs({ section: car, value: 1000000 }, 'ABCDE1234F'),
    { rate: 0, base: 0, amount: 0 },
    'a car of exactly 10 lakh collects nothing'
  );
  t.deepEqual(
    computeTcs({ section: car, value: 1062000 }, 'ABCDE1234F'),
    { rate: 1, base: 1062000, amount: 10620 },
    'above 10 lakh: 1% of the whole value'
  );
  t.notOk(getTcsSection('scrap', '2026-03-31'), 'nothing before the 2025 Act');
  const codes = getTcsSections().map((s) => s.collectionCode);
  t.equal(new Set(codes).size, codes.length, 'collection codes are unique');
  t.end();
});

async function sale(party: string, items: DocValueMap[]) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party,
    date,
    account: 'Debtors',
    items,
  }) as SalesInvoice;
  await doc.sync();
  return doc;
}

async function entries(name: string) {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceName: name, reverted: false },
  })) as { account: string; debit: string; credit: string }[];
  const map: Record<string, number> = {};
  for (const row of rows) {
    map[row.account] =
      (map[row.account] ?? 0) +
      fyo.pesa(row.debit).float -
      fyo.pesa(row.credit).float;
  }
  return map;
}

test('setup items and parties', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({ gstin: '29AAAAA0000A1Z5', companyName: 'Acme' });
  for (const [name, rate, tcsSection] of [
    ['Iron Scrap', 1000, 'scrap'],
    ['Car', 900000, 'motorVehicle'],
    ['Bolt', 10, null],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name,
        rate,
        tax: 'GST-18',
        hsnCode: '7204',
        tcsSection,
      })
      .sync();
  }
  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    addressLine1: '5 Palace Rd',
    city: 'Mysuru',
    state: 'Karnataka',
    postalCode: '570001',
    country: 'India',
  });
  await address.sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Dealer',
      gstin: '29BBBBB0000B1Z5',
      gstType: 'Registered Regular',
      address: address.name,
    })
    .sync();
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name: 'Walk-in' }).sync();
  t.pass();
});

let scrapBill: SalesInvoice;

test('scrap sale adds 2% TCS to the bill and owes it', async (t) => {
  scrapBill = await sale('Dealer', [
    { item: 'Iron Scrap', quantity: 10, rate: fyo.pesa(1000) },
  ]);
  t.equal(scrapBill.tcsAmount?.float, 236, '2% of 11,800 (incl. GST)');
  t.equal(scrapBill.grandTotal?.float, 12036, 'buyer pays the TCS');
  await scrapBill.submit();
  t.equal(scrapBill.tcsSection, 'scrap');
  t.equal(scrapBill.tcsRate, 2);
  t.equal(scrapBill.tcsBase?.float, 11800);
  t.equal(
    scrapBill.outstandingAmount?.float,
    12036,
    'outstanding includes TCS'
  );
  t.ok(
    await fyo.db.exists(ModelNameEnum.Account, 'TCS Payable'),
    'TCS Payable account opened on first use'
  );
  const posted = await entries(scrapBill.name!);
  t.equal(posted['Debtors'], 12036, 'buyer debited with TCS');
  t.equal(posted['TCS Payable'], -236, 'TCS credited as owed');
});

test('no PAN: higher rate', async (t) => {
  const bill = await sale('Walk-in', [
    { item: 'Iron Scrap', quantity: 10, rate: fyo.pesa(1000) },
  ]);
  t.equal(bill.tcsAmount?.float, 590, '5% of 11,800');
  await bill.submit();
});

test('motor vehicle only above 10 lakh', async (t) => {
  const below = await sale('Dealer', [
    { item: 'Car', quantity: 1, rate: fyo.pesa(800000) },
  ]);
  t.equal(below.tcsAmount?.float, 0, '9,44,000 with GST: no TCS');
  const above = await sale('Dealer', [
    { item: 'Car', quantity: 1, rate: fyo.pesa(900000) },
  ]);
  t.equal(above.tcsAmount?.float, 10620, '1% of 10,62,000');
  await above.submit();
});

test('items without TCS goods collect nothing', async (t) => {
  const bill = await sale('Dealer', [
    { item: 'Bolt', quantity: 5, rate: fyo.pesa(10) },
  ]);
  t.equal(bill.tcsAmount?.float ?? 0, 0);
  t.equal(bill.grandTotal?.float, 59);
  t.end();
});

test('two kinds of TCS goods on one bill are refused', async (t) => {
  const bill = await sale('Dealer', [
    { item: 'Iron Scrap', quantity: 1, rate: fyo.pesa(1000) },
    { item: 'Car', quantity: 1, rate: fyo.pesa(900000) },
  ]);
  try {
    await bill.submit();
    t.fail('expected an error');
  } catch (error) {
    t.match(String(error), /more than one kind of TCS goods/);
  }
});

test('a return reverses the TCS', async (t) => {
  const ret = (await scrapBill.getReturnDoc()) as Invoice;
  await ret.set('date', new Date('2026-05-20'));
  await ret.sync();
  await ret.submit();
  const tcs = (ret as SalesInvoice).tcsAmount?.float;
  t.equal(tcs, -236, 'negative TCS on the return');
  const posted = await entries(ret.name!);
  t.equal(posted['TCS Payable'], 236, 'TCS debited back');
  t.equal(posted['Debtors'], -12036, 'buyer credited in full');
});

test('e-invoice shows TCS as other charges', async (t) => {
  const docs = await getEDocuments(fyo, '2026-05-01', '2026-05-31');
  const doc = docs.find((d) => d.name === scrapBill.name)!;
  const json = buildEinvoice(doc) as unknown as {
    ValDtls: Record<string, number>;
  };
  t.equal(json.ValDtls.OthChrg, 236, 'OthChrg');
  t.equal(json.ValDtls.RndOffAmt, 0, 'no round-off');
  t.equal(json.ValDtls.TotInvVal, 12036, 'total includes TCS');
});

test('TCS Collections lists each bill with its code', async (t) => {
  const rows = await getTcsCollections(fyo, '2026-05-01', '2026-05-31');
  t.deepEqual(
    rows.map((r) => [r.collectionCode, r.rate, r.tcs.float, r.pan]),
    [
      ['1073', 2, 236, 'BBBBB0000B'],
      ['1073', 5, 590, ''],
      ['1075', 1, 10620, 'BBBBB0000B'],
      ['1073', 2, -236, 'BBBBB0000B'],
    ],
    'scrap, scrap without PAN, car, and the return'
  );
});

closeTestFyo(fyo, __filename);
