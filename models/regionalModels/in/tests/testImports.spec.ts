import { DocValueMap } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import { LandedCost } from 'models/inventory/LandedCost';
import { StockTransfer } from 'models/inventory/StockTransfer';
import { BillOfEntry } from 'models/regionalModels/in/BillOfEntry';
import { PurchaseInvoice } from 'models/regionalModels/in/PurchaseInvoice';
import { ModelNameEnum } from 'models/types';
import { getBookBillsOfEntry } from 'regional/in/gstr2b/bookDocuments';
import { reconcileGstr2b } from 'regional/in/gstr2b/matchGstr2b';
import { parseGstr2b } from 'regional/in/gstr2b/parseGstr2b';
import { getUnpaidCredits } from 'regional/in/itc';
import { getGstIssues } from 'reports/GoodsAndServiceTax/gstIssues';
import {
  getGSTR3BData,
  getGSTR3BJson,
} from 'reports/GoodsAndServiceTax/GSTR3B';
import {
  getGstr9cBooks,
  getNetItcClaimed,
} from 'reports/GoodsAndServiceTax/gstr9c';
import { buildGstr9Json, getGstr9Data } from 'reports/GoodsAndServiceTax/gstr9';
import { makeReversals } from 'reports/UnpaidCredit/UnpaidCredit';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

/** Imports, landed cost, credit that can't be claimed, and reversals. */
const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const gstin = '29AAAAA0000A1Z5'; // Karnataka
const inHand = 'Stock In Hand';
const cogs = 'Cost of Goods Sold';
const notBilled = 'Stock Received But Not Billed';
const day = (value: string) => new Date(`${value}T06:00:00Z`);

async function post<T extends Doc>(schemaName: string, values: DocValueMap) {
  const doc = fyo.doc.getNewDoc(schemaName, values) as T;
  await doc.sync();
  await doc.submit();
  return doc;
}

async function purchase(
  party: string,
  items: { item: string; quantity: number; blockedCredit?: boolean }[],
  values: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    account: 'Creditors',
    date: day('2026-05-01'),
  }) as PurchaseInvoice;
  await doc.set('party', party);
  for (const { item, quantity, blockedCredit } of items) {
    await doc.append('items', {});
    const row = doc.items!.at(-1)!;
    await row.set('item', item);
    await row.set('quantity', quantity);
    if (blockedCredit) {
      await row.set('blockedCredit', true);
    }
  }
  await doc.setMultiple(values);
  await doc.sync();
  await doc.submit();
  return doc;
}

async function receive(bill: PurchaseInvoice, date: string) {
  const receipt = (await bill.getStockTransfer()) as StockTransfer;
  await receipt.set('date', day(date));
  await receipt.sync();
  await receipt.submit();
  return receipt;
}

async function ledger(doc: Doc, reverted = false) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: {
      referenceName: String(doc.name),
      referenceType: doc.schemaName,
      ...(reverted ? {} : { reverted: false }),
    },
  });
  const totals: Record<string, number> = {};
  for (const { account, debit, credit } of rows) {
    const key = String(account);
    totals[key] =
      Math.round(((totals[key] ?? 0) + Number(debit) - Number(credit)) * 100) /
      100;
  }
  return totals;
}

async function stockRate(referenceName: string, item = 'Machine part') {
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.StockLedgerEntry, {
    fields: ['rate'],
    filters: { referenceName, item },
  });
  return Number(row.rate);
}

async function fails(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

const saved: Record<string, Doc> = {};

test('setup', async () => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({
    gstin,
    enableInventory: true,
    enablePartialPayment: true,
  });
  for (const values of [
    { name: 'Machine part', rate: 1000, trackItem: true, hsnCode: '8471' },
    { name: 'Fan', rate: 100, trackItem: true, hsnCode: '8414' },
    { name: 'Lunch', rate: 200, itemType: 'Service', hsnCode: '996331' },
    { name: 'Design', rate: 500, itemType: 'Service', hsnCode: '998313' },
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { ...values, tax: 'GST-18', for: 'Both' })
      .sync();
  }
  for (const values of [
    { name: 'Shenzhen Co', gstType: 'Overseas' },
    {
      name: 'Local Co',
      gstType: 'Registered Regular',
      gstin: '29BBBBB0000B1Z5',
    },
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, { ...values, role: 'Supplier' })
      .sync();
  }
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Buyer', role: 'Customer' })
    .sync();
});

test("goods from abroad carry no GST on the supplier's bill", async (t) => {
  const bill = await purchase('Shenzhen Co', [
    { item: 'Machine part', quantity: 10 },
    { item: 'Design', quantity: 1 },
  ]);
  saved.importBill = bill;
  t.notOk(bill.items![0].tax, 'goods: customs collects the tax');
  t.equal(bill.items![1].tax, 'IGST-18', 'services keep IGST');

  const problems = (await getGstIssues(fyo, '2026-05-01', '2026-05-31')).map(
    ({ problem }) => problem
  );
  t.ok(problems.some((text) => text.includes('without a bill of entry')));
  t.notOk(problems.some((text) => text.includes('no GST tax template')));
});

test('changing the supplier brings the GST back', async (t) => {
  const bill = fyo.doc.getNewDoc(
    ModelNameEnum.PurchaseInvoice
  ) as PurchaseInvoice;
  await bill.set('party', 'Shenzhen Co');
  await bill.append('items', {});
  await bill.items![0].set('item', 'Machine part');
  t.notOk(bill.items![0].tax);
  await bill.set('party', 'Local Co');
  t.equal(bill.items![0].tax, 'GST-18');
  await bill.set('party', 'Shenzhen Co');
  t.notOk(bill.items![0].tax);
});

test('bill of entry', async (t) => {
  const receipt = await receive(
    saved.importBill as PurchaseInvoice,
    '2026-05-03'
  );
  saved.receipt = receipt;
  t.equal(await stockRate(receipt.name!), 1000);

  const entry = fyo.doc.getNewDoc(ModelNameEnum.BillOfEntry, {
    beNumber: '1234567',
    portCode: 'INNSA1',
    date: '2026-05-02',
    paidFrom: 'Cash',
  }) as BillOfEntry;
  await entry.set('purchaseInvoice', saved.importBill.name);
  t.equal(entry.supplier, 'Shenzhen Co', 'supplier comes from the bill');
  await entry.append('items', {});
  const [line] = entry.items!;
  await line.set('description', 'Machine parts');
  await line.set('assessableValue', fyo.pesa(10000));
  await line.set('dutyRate', 10);
  await line.set('igstRate', 18);
  // Duty 1,000 + surcharge 100; IGST 18% of 11,100
  t.equal(line.basicDuty!.float, 1000);
  t.equal(line.surcharge!.float, 100);
  t.equal(line.igst!.float, 1998);
  await entry.sync();
  await entry.submit();
  saved.entry = entry;
  t.deepEqual(await ledger(entry), {
    IGST: 1998,
    'Customs Duty': 1100,
    Cash: -3098,
  });

  t.ok(
    (
      await fails(() =>
        post(ModelNameEnum.BillOfEntry, {
          beNumber: '1234567',
          portCode: 'INNSA1',
          date: '2026-06-02',
          supplier: 'Shenzhen Co',
          paidFrom: 'Cash',
          items: [{ description: 'Again', assessableValue: 1 }],
        })
      )
    ).includes('already entered'),
    'the same bill of entry twice is refused'
  );
  const problems = await getGstIssues(fyo, '2026-05-01', '2026-05-31');
  t.notOk(
    problems.some(({ problem }) => problem.includes('without a bill of entry'))
  );
});

test('landed cost goes to stock, and to cost of goods sold for goods gone', async (t) => {
  // 4 of the 10 are sold before the duty is added.
  const shipment = fyo.doc.getNewDoc(ModelNameEnum.Shipment, {
    party: 'Buyer',
    date: day('2026-05-05'),
    items: [
      { item: 'Machine part', location: 'Stores', quantity: 4, rate: 1500 },
    ],
  });
  await shipment.sync();
  await shipment.submit();
  t.equal((await ledger(shipment))[cogs], 4000);

  const values = {
    date: '2026-05-06',
    receipts: [{ purchaseReceipt: saved.receipt.name }],
    charges: [
      {
        description: 'Customs duty',
        account: 'Customs Duty',
        amount: fyo.pesa(1100),
        billOfEntry: saved.entry.name,
      },
    ],
  };
  const cost = await post<LandedCost>(ModelNameEnum.LandedCost, values);
  saved.cost = cost;
  t.equal(cost.items!.length, 1);
  t.deepEqual(await ledger(cost), {
    'Customs Duty': -1100,
    [inHand]: 660,
    [cogs]: 440,
  });
  t.equal(await stockRate(saved.receipt.name!), 1110);

  t.ok(
    (await fails(() => post(ModelNameEnum.LandedCost, values))).includes(
      'already in Landed Cost'
    ),
    'the same duty is not added twice'
  );
  t.ok(
    (await fails(() => saved.entry.cancel())).includes('Cancel that first'),
    'its bill of entry stays'
  );
  t.ok(
    (await fails(() => saved.receipt.cancel())).includes('Cancel that first'),
    'its receipt stays'
  );
});

test('a landed cost is cancelled only while the goods have not moved', async (t) => {
  await saved.cost.cancel();
  t.equal(await stockRate(saved.receipt.name!), 1000);
  t.deepEqual(await ledger(saved.cost, true), {
    'Customs Duty': 0,
    [inHand]: 0,
    [cogs]: 0,
  });

  const again = await post<LandedCost>(ModelNameEnum.LandedCost, {
    date: '2026-05-06',
    distributeBy: 'Quantity',
    receipts: [{ purchaseReceipt: saved.receipt.name }],
    charges: [{ account: 'Customs Duty', amount: fyo.pesa(1100) }],
  });
  await post(ModelNameEnum.Shipment, {
    party: 'Buyer',
    date: day('2026-05-07'),
    items: [
      { item: 'Machine part', location: 'Stores', quantity: 1, rate: 1500 },
    ],
  });
  t.ok((await fails(() => again.cancel())).includes("can't be cancelled"));
  t.equal(await stockRate(saved.receipt.name!), 1110, 'nothing changed');
});

test("GST that can't be claimed is a cost", async (t) => {
  const lunch = await purchase('Local Co', [
    { item: 'Lunch', quantity: 1, blockedCredit: true },
    { item: 'Design', quantity: 1 },
  ]);
  const posted = await ledger(lunch);
  const expense = String(lunch.items![0].account);
  t.equal(posted.CGST, 45, 'only the claimable line');
  t.equal(posted.SGST, 45);
  t.equal(posted[expense], 736, '700 and 36 of tax');
  t.equal(posted.Creditors, -826);

  const fans = await purchase('Local Co', [
    { item: 'Fan', quantity: 5, blockedCredit: true },
  ]);
  t.deepEqual(await ledger(fans), { Creditors: -590, [notBilled]: 590 });
  const receipt = await receive(fans, '2026-05-10');
  t.equal(await stockRate(receipt.name!, 'Fan'), 118, 'stock carries the tax');
  t.equal((await ledger(receipt))[notBilled], -590, 'clears what was billed');

  const note = (await fans.getReturnDoc()) as PurchaseInvoice;
  t.ok(note.items![0].blockedCredit, 'a return keeps the tick');
  await note.set('date', day('2026-06-12'));
  await note.sync();
  await note.submit();
  t.deepEqual(await ledger(note), { Creditors: 590, [notBilled]: -590 });
});

test('GSTR-3B and GSTR-9 show imports and lost credit', async (t) => {
  const data = await getGSTR3BData(fyo, '2026-05-01', '2026-05-31');
  const json = JSON.parse(getGSTR3BJson(data, gstin, '2026-05-31'));
  const tax = (iamt: number, camt = 0) => ({
    iamt,
    camt,
    samt: camt,
    csamt: 0,
  });
  t.deepEqual(json.itc_elg, {
    itc_avl: [
      { ty: 'OTH', ...tax(0, 108) },
      { ty: 'IMPG', ...tax(1998) },
      { ty: 'IMPS', ...tax(0) },
      { ty: 'ISRC', ...tax(0) },
    ],
    itc_rev: [
      { ty: 'RUL', ...tax(0, 63) },
      { ty: 'OTH', ...tax(0) },
    ],
    itc_net: tax(1998, 45),
    itc_inelg: [{ ty: 'RUL', ...tax(0) }],
  });

  const annual = JSON.parse(
    buildGstr9Json(await getGstr9Data(fyo, 2026), gstin)
  );
  t.deepEqual(annual.table6.iog, [
    { itc_typ: 'ip', iamt: 1998, csamt: 0 },
    { itc_typ: 'cg', iamt: 0, csamt: 0 },
  ]);
  // The fans went back in June, so only lunch is left for the year.
  t.deepEqual(annual.table7.sec17, tax(0, 18));
});

test('bills of entry are checked against GSTR-2B', async (t) => {
  const books = await getBookBillsOfEntry(fyo, '2026-05-01', '2026-05-31');
  const boe = { portcode: 'INNSA1', boedt: '02-05-2026', isamd: 'N', cess: 0 };
  const { documents } = parseGstr2b({
    data: {
      gstin,
      rtnprd: '052026',
      docdata: {
        impg: [{ ...boe, boenum: 1234567, txval: 11100, igst: 1998 }],
        impgsez: [
          {
            ctin: '29CCCCC0000C1Z5',
            trdnm: 'SEZ Co',
            boe: [{ ...boe, boenum: 7654321, txval: 100, igst: 18 }],
          },
        ],
      },
    },
  });
  t.deepEqual(
    reconcileGstr2b(documents, books).map(({ status, portal }) => [
      portal?.number,
      status,
    ]),
    [
      ['1234567', 'Matched'],
      ['7654321', 'Missing in books'],
    ]
  );
});

test('credit on a bill unpaid for 180 days goes back, and returns once paid', async (t) => {
  // 1,180 billed on 1 July; 180 days end on 28 December.
  const bill = await purchase('Local Co', [{ item: 'Fan', quantity: 10 }], {
    date: day('2026-07-01'),
  });
  const due = async (date: string) =>
    (await getUnpaidCredits(fyo, date)).filter(
      ({ name }) => name === bill.name
    );
  t.equal((await due('2026-12-28')).length, 0, 'day 180 is still in time');

  const pay = async (amount: number, date: string) => {
    const payment = bill.getPayment()!;
    await payment.setMultiple({
      date: day(date),
      paymentMethod: 'Cash',
      account: 'Cash',
    });
    await payment.set('amount', fyo.pesa(amount));
    await payment.sync();
    await payment.submit();
    await bill.load();
  };
  await pay(295, '2026-08-01');
  const [late] = await due('2026-12-29');
  t.equal(late.payBy, '2026-12-28');
  t.equal(late.type, 'Reverse');
  t.deepEqual(
    [late.igst.float, late.cgst.float, late.sgst.float],
    [0, 67.5, 67.5],
    'three quarters unpaid, so three quarters of 90'
  );

  t.ok((await makeReversals(fyo, '2026-12-29')) >= 1);
  t.equal(await makeReversals(fyo, '2026-12-29'), 0, 'drafts are not doubled');
  const [draft] = await fyo.db.getAllRaw(ModelNameEnum.ItcReversal, {
    fields: ['name'],
    filters: { purchaseInvoice: bill.name! },
  });
  const entry = await fyo.doc.getDoc(
    ModelNameEnum.ItcReversal,
    draft.name as string
  );
  await entry.submit();
  t.deepEqual(await ledger(entry), {
    CGST: -67.5,
    SGST: -67.5,
    'GST Credit to Reclaim': 135,
  });
  t.equal((await due('2026-12-30')).length, 0, 'nothing left to give back');
  const december = await getGSTR3BData(fyo, '2026-12-01', '2026-12-31');
  t.equal(december.itcReversed.cgst.float, 67.5);
  t.equal(december.net.cgst.float, 67.5, 'it is owed');

  await pay(885, '2027-01-10');
  const reclaim = fyo.doc.getNewDoc(ModelNameEnum.ItcReversal, {
    date: '2027-01-15',
    type: 'Reclaim',
    reason: 'Rule 37',
  });
  await reclaim.set('purchaseInvoice', bill.name);
  t.equal((reclaim.cgst as { float: number }).float, 67.5, 'filled in');
  await reclaim.sync();
  await reclaim.submit();
  t.deepEqual(await ledger(reclaim), {
    CGST: 67.5,
    SGST: 67.5,
    'GST Credit to Reclaim': -135,
  });
  const january = await getGSTR3BData(fyo, '2027-01-01', '2027-01-31');
  t.equal(january.itc.cgst.float, 67.5);
  t.equal(january.itcReclaimed.cgst.float, 67.5);
  t.equal((await due('2027-01-16')).length, 0);
});

test('credit lost for good is an expense and never comes back', async (t) => {
  const entry = await post(ModelNameEnum.ItcReversal, {
    date: '2027-02-01',
    reason: 'Rule 42',
    igst: fyo.pesa(10),
  });
  t.deepEqual(await ledger(entry), { IGST: -10, 'GST Credit Not Allowed': 10 });
  t.ok(
    await fails(() =>
      post(ModelNameEnum.ItcReversal, {
        date: '2027-02-01',
        type: 'Reclaim',
        reason: 'Rule 42',
        igst: fyo.pesa(10),
      })
    )
  );
});

test('the year agrees with the ledger in GSTR-9C', async (t) => {
  const books = await getGstr9cBooks(fyo, 2026);
  // 1,998 + design 90 + July's fans 180 - rule 42 10; the credit given back
  // for late payment was claimed again.
  t.equal(getNetItcClaimed(books.gstr9), 2258);
  t.equal(
    books.itcPerBooks,
    2348,
    'and 90 on the service from abroad billed without reverse charge'
  );
  const imported = books.expenses.find((expense) => expense.imported)!;
  t.equal(imported.itcEligible, 1998);
});

test('a composition dealer claims no credit', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({ compositionCategory: 'Trader' });
  const bill = await purchase('Local Co', [{ item: 'Lunch', quantity: 1 }], {
    date: day('2027-02-05'),
  });
  t.ok(bill.items![0].blockedCredit);
  t.notOk((await ledger(bill)).CGST);
});

closeTestFyo(fyo, __filename);
