import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { SalesInvoice } from 'models/regionalModels/in/SalesInvoice';
import { getEDocuments } from 'regional/in/edocs/eDocuments';
import { getTcsCollections } from 'reports/TcsCollections/TcsCollections';
import { buildEinvoice } from 'regional/in/edocs/einvoiceJson';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { TcsChallan } from 'models/regionalModels/in/TcsChallan';
import { computeTcs, getTcsRate, getTcsSection, getTcsSections } from '..';
import {
  buildForm143,
  getCollecteeCode,
  getForm143FileName,
  getForm143Problems,
} from '../form143';
import { loadForm143 } from '../form143Data';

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
  t.equal(getTcsRate(scrap, 'ABCPE1234F'), 2, 'scrap at 2% with PAN');
  t.equal(getTcsRate(scrap, ''), 5, 'without PAN: 5% (more than twice 2%)');
  t.equal(
    getTcsRate({ ...scrap, rate: 15 }, ''),
    20,
    'without PAN: twice the rate, but never above 20%'
  );
  const car = getTcsSection('motorVehicle', date)!;
  t.equal(getTcsRate(car, ''), 5, 'car without PAN: 5%');
  t.deepEqual(
    computeTcs({ section: car, value: 1000000 }, 'ABCPE1234F'),
    { rate: 0, base: 0, amount: 0 },
    'a car of exactly 10 lakh collects nothing'
  );
  t.deepEqual(
    computeTcs({ section: car, value: 1062000 }, 'ABCPE1234F'),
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

test('TCS challan pays the quarter net of returns', async (t) => {
  const challan = fyo.doc.getNewDoc(ModelNameEnum.TcsChallan, {
    date: '2026-06-07',
    depositAccount: 'Cash',
    bsrCode: '0510001',
    challanNumber: '00051',
  }) as TcsChallan;
  await challan.set('collectedUpTo', '2026-05-31');
  t.equal(challan.collections?.length, 4, 'three sales and the return');
  t.equal(challan.tcsAmount?.float, 11210, '236 + 590 + 10,620 - 236');
  await challan.sync();
  await challan.submit();
  const posted = await entries(challan.name!);
  t.equal(posted['TCS Payable'], 11210, 'TCS payable cleared');
  t.equal(posted['Cash'], -11210, 'paid from cash');

  const again = fyo.doc.getNewDoc(ModelNameEnum.TcsChallan, {
    date: '2026-06-08',
    depositAccount: 'Cash',
  }) as TcsChallan;
  await again.set('collectedUpTo', '2026-05-31');
  t.equal(again.collections?.length ?? 0, 0, 'nothing left to pay');
  await again.append('collections', {
    bill: scrapBill.name,
    tcs: fyo.pesa(236),
  });
  try {
    await again.sync();
    t.fail('paid twice');
  } catch (error) {
    t.match(String(error), /already paid by challan/, 'cannot pay twice');
  }
});

test('Form 143 file from the books', async (t) => {
  t.equal(getCollecteeCode('AAACA1234A'), '1', 'company');
  t.equal(getCollecteeCode('ABCPK1234F'), '2', 'individual');
  t.equal(getCollecteeCode(''), '10', 'no PAN: others');

  const address = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Head office',
    addressLine1: '12, 3rd Cross, Peenya Industrial Area',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560058',
    country: 'India',
  });
  await address.sync();
  const print = await fyo.doc.getDoc(ModelNameEnum.PrintSettings);
  await print.setAndSync({
    companyName: 'Acme Works',
    address: address.name,
    email: 'accounts@acme.example',
    phone: '+91 98450 12345',
  });
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({
    tan: 'BLRA12345E',
    deductorType: 'K',
    responsiblePerson: 'Asha Rao',
    responsibleDesignation: 'Director',
    responsiblePan: 'ABCPR1234K',
  });

  const { statement, problems } = await loadForm143(fyo, {
    taxYear: 2026,
    quarter: 1,
    created: '2026-07-10',
  });
  t.deepEqual(problems, [], 'every collection is in a challan');
  // One of the two buyers has no PAN: FVU 1.2 needs 85% with a PAN.
  t.deepEqual(
    getForm143Problems(statement).map((p) => p.message),
    [
      'Only 1 of 2 buyers have a PAN. The return is refused when fewer than 85% do: add the missing PANs.',
    ],
    'only the PAN share stands in the way (T-FV-4276)'
  );
  t.equal(statement.challans.length, 1);
  t.deepEqual(
    statement.challans[0].deductees.map((d) => [d.name, d.tax]),
    [
      ['Walk-in', 590],
      ['Dealer', 10620],
    ],
    'the returned scrap sale nets to nothing and is left out'
  );

  const rows = buildForm143(statement)
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split('^'));
  t.deepEqual(
    rows.map((row) => [row[1], row.length]),
    [
      ['FH', 18],
      ['BH', 72],
      ['CD', 30],
      ['DD', 45],
      ['DD', 45],
    ],
    'one batch, one challan, two collectees, every field'
  );
  const [fh, bh, cd, walkIn, dealer] = rows;
  t.equal(fh[2], 'TC1', 'TCS file type');
  t.equal(fh[7], 'BLRA12345E');
  t.equal(bh[4], '143', 'form number');
  t.equal(bh[16], '202627', 'tax year');
  t.equal(bh[46], '11210.00', 'batch deposit total');
  t.deepEqual(
    [cd[7], cd[14], cd[16], cd[18], cd[20], cd[21]],
    ['11210.00', '0510001', '51', '07062026', '11210.00', '11210.00'],
    'challan record'
  );
  t.deepEqual(
    [dealer[7], dealer[10], dealer[11], dealer[13], dealer[14]],
    ['BBBBB0000B', 'N', '8', 'N', '1075'],
    'resident, body of individuals by PAN, motor vehicle code'
  );
  t.deepEqual(
    [dealer[19], dealer[23], dealer[24], dealer[27]],
    ['1062000.00', '10620.00', '10620.00', '1.0000'],
    'amount received, TCS and rate'
  );
  t.deepEqual(
    [walkIn[7], walkIn[11], walkIn[14], walkIn[27], walkIn[31]],
    ['PANNOTAVBL', '10', '1073', '5.0000', 'C'],
    'no PAN: higher rate flagged'
  );
  t.equal(getForm143FileName(statement), 'BLRA12345E_143_Q1_2026-27.txt');
});

closeTestFyo(fyo, __filename);
