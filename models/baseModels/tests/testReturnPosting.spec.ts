import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const item = 'Return Posting Item';
const party = 'Return Posting Party';

type Entry = { account: string; debit: number; credit: number };

async function entries(name: string): Promise<Entry[]> {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceName: name },
    orderBy: 'account',
    order: 'asc',
  })) as { account: string; debit: string; credit: string }[];
  return rows.map((r) => ({
    account: r.account,
    debit: fyo.pesa(r.debit).float,
    credit: fyo.pesa(r.credit).float,
  }));
}

function balances(list: Entry[]) {
  const map: Record<string, number> = {};
  for (const e of list) {
    map[e.account] = (map[e.account] ?? 0) + e.debit - e.credit;
  }
  for (const key of Object.keys(map)) {
    map[key] = Math.round(map[key] * 100) / 100;
  }
  return map;
}

test('setup', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: item,
      rate: 100,
      unit: 'Unit',
      tax: 'GST-18',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: party, role: 'Both' })
    .sync();
  t.pass();
});

for (const schemaName of [
  ModelNameEnum.SalesInvoice,
  ModelNameEnum.PurchaseInvoice,
] as const) {
  test(`${schemaName} return reverses every ledger entry`, async (t) => {
    const bill = fyo.doc.getNewDoc(schemaName, {
      party,
      account:
        schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
      date: new Date('2026-04-02'),
      items: [{ item, rate: fyo.pesa(1000), quantity: 2, tax: 'GST-18' }],
    }) as Invoice;
    await bill.sync();
    await bill.submit();

    const ret = (await bill.getReturnDoc()) as Invoice;
    await ret.sync();
    await ret.submit();

    const original = await entries(bill.name!);
    const reversal = await entries(ret.name!);
    t.ok(
      reversal.every((e) => e.debit >= 0 && e.credit >= 0),
      'no negative amounts in the return entries'
    );
    t.deepEqual(
      reversal,
      original.map(({ account, debit, credit }) => ({
        account,
        debit: credit,
        credit: debit,
      })),
      'return mirrors the original entries'
    );

    const net = balances([...original, ...reversal]);
    t.ok(
      Object.values(net).every((v) => v === 0),
      `bill and full return net to zero: ${JSON.stringify(net)}`
    );
  });
}

closeTestFyo(fyo, __filename);
