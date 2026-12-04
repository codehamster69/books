import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Rounding Item';
const party = 'Rounding Party';

async function balances(name: string) {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceName: name, reverted: false },
  })) as { account: string; debit: string; credit: string }[];
  const map: Record<string, number> = {};
  for (const r of rows) {
    map[r.account] =
      (map[r.account] ?? 0) +
      fyo.pesa(r.debit).float -
      fyo.pesa(r.credit).float;
  }
  for (const key of Object.keys(map)) {
    map[key] = Math.round(map[key] * 100) / 100;
  }
  return map;
}

function bill(schemaName: string, rate: number, roundTotal?: boolean) {
  return fyo.doc.getNewDoc(schemaName, {
    party,
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    date: new Date('2026-04-02'),
    items: [{ item, rate: fyo.pesa(rate), quantity: 1, tax: 'GST-18' }],
    ...(roundTotal === undefined ? {} : { roundTotal }),
  }) as Invoice;
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: item, rate: 100, unit: 'Unit' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: party, role: 'Both' })
    .sync();
  t.pass();
});

test('totals are not rounded unless asked', async (t) => {
  const doc = bill(ModelNameEnum.SalesInvoice, 1991.53);
  await doc.runFormulas();
  t.equal(doc.roundTotal, false);
  t.equal(doc.grandTotal!.round(2), '2350.01');
  t.ok(doc.roundOff!.isZero());
});

test('the company setting rounds new invoices', async (t) => {
  await fyo.singles.AccountingSettings!.setAndSync('roundInvoiceTotal', true);
  const doc = bill(ModelNameEnum.SalesInvoice, 1991.53);
  t.equal(doc.roundTotal, true, 'new invoices take the setting');
  await fyo.singles.AccountingSettings!.setAndSync('roundInvoiceTotal', false);
});

test('a rounded sales invoice posts the difference to Round Off', async (t) => {
  const doc = bill(ModelNameEnum.SalesInvoice, 1991.53, true);
  await doc.sync();
  t.equal(doc.grandTotal!.float, 2350, 'total rounds down to the rupee');
  t.equal(doc.roundOff!.float, -0.01);
  t.equal(doc.outstandingAmount!.float, 2350, 'the party owes the round sum');
  await doc.submit();

  const roundOffAccount = fyo.singles.AccountingSettings!
    .roundOffAccount as string;
  t.deepEqual(await balances(doc.name!), {
    Debtors: 2350,
    Sales: -1991.53,
    CGST: -179.24,
    SGST: -179.24,
    [roundOffAccount]: 0.01,
  });
});

test('a rounded purchase invoice rounds up and posts the difference', async (t) => {
  const doc = bill(ModelNameEnum.PurchaseInvoice, 1694.5, true);
  await doc.sync();
  // 1694.50 + 2 x 152.505 = 1999.51, rounded to 2000.
  t.equal(doc.grandTotal!.float, 2000);
  t.equal(doc.roundOff!.float, 0.49);
  await doc.submit();

  const roundOffAccount = fyo.singles.AccountingSettings!
    .roundOffAccount as string;
  const posted = await balances(doc.name!);
  t.equal(posted.Creditors, -2000);
  t.equal(posted[roundOffAccount], 0.49);
});

test('a return from a rounded invoice mirrors its total', async (t) => {
  const doc = bill(ModelNameEnum.SalesInvoice, 1991.53, true);
  await doc.sync();
  await doc.submit();
  const ret = (await doc.getReturnDoc()) as Invoice;
  await ret.sync();
  t.equal(ret.roundTotal, true);
  t.equal(ret.grandTotal!.float, -2350);
  t.equal(ret.roundOff!.float, 0.01);
});

closeTestFyo(fyo, __filename);
