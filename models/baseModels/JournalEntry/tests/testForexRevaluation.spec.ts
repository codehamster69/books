import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { localDay } from 'utils/localDay';
import { getRevaluation, postRevaluation } from '../forexRevaluation';

/**
 * Open bills in US dollars revalued at a period-end rate: a sale gains when
 * the rupee weakens, a purchase loses; the journal is reversed the next day.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

async function bill(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  rate: number,
  exchangeRate: number
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party,
    date: '2026-03-10',
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    currency: 'USD',
    exchangeRate,
    items: [{ item: 'Software', quantity: 1, rate: fyo.pesa(rate) }],
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

async function balances(name: string) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceName: name, reverted: false },
  });
  const map: Record<string, number> = {};
  for (const row of rows) {
    map[String(row.account)] =
      (map[String(row.account)] ?? 0) +
      fyo.pesa(row.debit as string).float -
      fyo.pesa(row.credit as string).float;
  }
  return map;
}

test('revaluation at a period-end rate', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Software',
      rate: fyo.pesa(1),
      for: 'Both',
      itemType: 'Service',
    })
    .sync();
  for (const name of ['US Client', 'US Vendor']) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, { name, currency: 'USD' })
      .sync();
  }
  const sale = await bill(ModelNameEnum.SalesInvoice, 'US Client', 100, 80);
  const purchase = await bill(
    ModelNameEnum.PurchaseInvoice,
    'US Vendor',
    50,
    80
  );
  t.equal(sale.outstandingAmount?.float, 8000, 'sale booked at 80');

  const lines = await getRevaluation(fyo, '2026-03-31', { USD: 82 });
  t.deepEqual(
    lines.map((l) => [l.name, l.foreignOutstanding, l.revalued, l.gain]),
    [
      [sale.name, 100, 8200, 200],
      [purchase.name, 50, 4100, -100],
    ],
    'sale gains 200, purchase loses 100'
  );
  t.deepEqual(
    await getRevaluation(fyo, '2026-03-09', { USD: 82 }),
    [],
    'bills dated after the revaluation date are left out'
  );

  const [entry, reversal] = await postRevaluation(fyo, '2026-03-31', lines);
  t.deepEqual(
    await balances(entry),
    { Debtors: 200, Creditors: -100, 'Exchange Gain/Loss': -100 },
    'net gain of 100 credited'
  );
  t.deepEqual(
    await balances(reversal),
    { Debtors: -200, Creditors: 100, 'Exchange Gain/Loss': 100 },
    'reversed the next day'
  );
  const reversalDoc = await fyo.doc.getDoc(
    ModelNameEnum.JournalEntry,
    reversal
  );
  t.equal(localDay(reversalDoc.date), '2026-04-01');
  await sale.load();
  t.equal(sale.outstandingAmount?.float, 8000, 'the bill is untouched');

  try {
    await postRevaluation(fyo, '2026-03-31', [], 'No such account');
    t.fail('missing account');
  } catch (error) {
    t.match(String(error), /does not exist/, 'account must exist');
  }
});

closeTestFyo(fyo, __filename);
