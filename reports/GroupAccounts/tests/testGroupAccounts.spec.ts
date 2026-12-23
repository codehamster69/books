import { ModelNameEnum } from 'models/types';
import {
  consolidate,
  formatAmount,
  getAccountKey,
  StatementRow,
} from 'reports/GroupAccounts/consolidate';
import { getStatementMatrix } from 'reports/GroupAccounts/exportRows';
import {
  buildGroupFile,
  GroupAccount,
  GroupFile,
  parseGroupFile,
  RootType,
} from 'reports/GroupAccounts/groupFile';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { generateXLSX, parseXLSX } from 'utils/xlsx';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const GSTIN = {
  A: '27AAAAA1111A1Z5',
  B: '27BBBBB2222B1Z5',
  C: '29CCCCC3333C1Z5',
};
type Id = keyof typeof GSTIN;

const chart: Record<string, [RootType, string, string]> = {
  Cash: ['Asset', 'Current Assets', 'Cash'],
  Debtors: ['Asset', 'Current Assets', 'Receivable'],
  'Stock In Hand': ['Asset', 'Current Assets', 'Stock'],
  Creditors: ['Liability', 'Current Liabilities', 'Payable'],
  Capital: ['Equity', 'Equity', ''],
  Sales: ['Income', 'Income', ''],
  Purchases: ['Expense', 'Expenses', ''],
  Rent: ['Expense', 'Expenses', ''],
};

/** Each entry: debit account, credit account, amount, party company. */
type Entry = [string, string, number, Id?];

function file(id: Id, entries: Entry[], month = '2025-05'): GroupFile {
  const accounts = new Map<string, number[]>();
  const parties = new Map<Id, Map<string, number[]>>();
  const add = (
    map: Map<string, number[]>,
    name: string,
    d: number,
    c: number
  ) => {
    const [debit, credit] = map.get(name) ?? [0, 0];
    map.set(name, [debit + d, credit + c]);
  };
  for (const [dr, cr, amount, party] of entries) {
    add(accounts, dr, amount, 0);
    add(accounts, cr, 0, amount);
    if (party) {
      const map = parties.get(party) ?? new Map<string, number[]>();
      parties.set(party, map);
      add(map, dr, amount, 0);
      add(map, cr, 0, amount);
    }
  }
  const months = ([d, c]: number[]): GroupAccount['months'] => [
    [month, String(d), String(c)],
  ];

  return {
    format: 'ledra-group-figures',
    version: 1,
    company: {
      name: `Company ${id}`,
      gstin: GSTIN[id],
      pan: '',
      currency: 'INR',
      fiscalYearStart: '2025-04-01',
    },
    exportedAt: '2026-04-05T10:00:00.000Z',
    accounts: [...accounts].map(([name, totals]) => ({
      name,
      rootType: chart[name][0],
      accountType: chart[name][2],
      path: [chart[name][1]],
      months: months(totals),
    })),
    parties: [...parties].map(([party, map]) => ({
      name: `Company ${party} as a party`,
      gstin: GSTIN[party],
      pan: '',
      accounts: [...map].map(([account, totals]) => ({
        account,
        months: months(totals),
      })),
    })),
  };
}

const a = file('A', [
  ['Cash', 'Capital', 500000],
  ['Debtors', 'Sales', 200000, 'B'],
  ['Cash', 'Debtors', 100000, 'B'],
  ['Cash', 'Sales', 50000],
  ['Rent', 'Cash', 20000],
  ['Purchases', 'Creditors', 30000, 'C'],
]);
// B has booked a payment of 10,000 that A has not received yet.
const b = file('B', [
  ['Cash', 'Capital', 300000],
  ['Purchases', 'Creditors', 200000, 'A'],
  ['Creditors', 'Cash', 110000, 'A'],
  ['Cash', 'Sales', 260000],
]);
const c = file('C', [
  ['Cash', 'Capital', 100000],
  ['Debtors', 'Sales', 30000, 'A'],
]);

const period = { from: '2025-04', to: '2026-03' };

function row(rows: StatementRow[], label: string) {
  return rows.find((r) => r.label === label)?.values.map(Number_);
}

const Number_ = (v: bigint) => Number(formatAmount(v));

test('three companies, hand worked', (t) => {
  const result = consolidate([a, b, c], period);
  const pl = result.profitAndLoss;
  const bs = result.balanceSheet;

  // Company A, B, C, inter-company, total.
  t.deepEqual(row(pl, 'Sales'), [250000, 260000, 30000, -230000, 310000]);
  t.deepEqual(row(pl, 'Purchases'), [30000, 200000, 0, -230000, 0]);
  t.deepEqual(row(pl, 'Rent'), [20000, 0, 0, 0, 20000]);
  t.deepEqual(
    row(pl, 'Profit (or loss, if negative)'),
    [200000, 60000, 30000, 0, 290000]
  );

  t.deepEqual(row(bs, 'Cash'), [630000, 450000, 100000, 0, 1180000]);
  t.deepEqual(row(bs, 'Debtors'), [100000, 0, 30000, -120000, 10000]);
  t.deepEqual(row(bs, 'Creditors'), [30000, 90000, 0, -120000, 0]);
  const assets = [730000, 450000, 130000, -120000, 1190000];
  t.deepEqual(row(bs, 'Total Assets'), assets);
  t.deepEqual(row(bs, 'Total Liabilities and Equity'), assets);

  const owes = result.suggestions.find(
    (s) => s.kind === 'balance' && s.seller === 0 && s.buyer === 1
  )!;
  t.equal(Number_(owes.sellerAmount), 100000, 'A says B owes 1,00,000');
  t.equal(Number_(owes.buyerAmount), 90000, "B's books show 90,000");
  t.equal(Number_(owes.matched), 90000);
  t.equal(result.suggestions.length, 4);
  t.deepEqual(result.warnings, []);
  t.end();
});

test('an elimination can be switched off', (t) => {
  const on = consolidate([a, b, c], period);
  const off = consolidate([a, b, c], {
    ...period,
    off: new Set(on.suggestions.map((s) => s.id)),
  });
  t.deepEqual(row(off.profitAndLoss, 'Sales')?.slice(3), [0, 540000]);
  t.deepEqual(row(off.balanceSheet, 'Debtors')?.slice(3), [0, 130000]);
  t.deepEqual(
    row(off.balanceSheet, 'Total Assets'),
    row(off.balanceSheet, 'Total Liabilities and Equity')
  );
  t.end();
});

test('goods bought from a group company and held as stock', (t) => {
  const seller = file('A', [['Debtors', 'Sales', 1000, 'B']]);
  const buyer = file('B', [['Stock In Hand', 'Creditors', 1000, 'A']]);
  const auto = consolidate([seller, buyer], period);
  const trade = auto.suggestions.find((s) => s.kind === 'trade')!;
  t.equal(Number_(trade.matched), 0, 'the buyer has no expense to set off');
  t.equal(Number_(trade.buyerStock), 1000);
  t.deepEqual(row(auto.profitAndLoss, 'Sales'), [1000, 0, 0, 1000]);

  // The user removes the 200 of profit still in stock by hand.
  const key = (name: string, from: GroupFile) =>
    getAccountKey(from.accounts.find((x) => x.name === name)!);
  const manual = consolidate([seller, buyer], {
    ...period,
    manual: [
      {
        debit: key('Sales', seller),
        credit: key('Stock In Hand', buyer),
        amount: '200',
        note: 'profit in stock',
      },
    ],
  });
  const bs = manual.balanceSheet;
  t.deepEqual(row(bs, 'Stock In Hand'), [0, 1000, -200, 800]);
  t.deepEqual(row(bs, 'Profit not yet moved to capital'), [1000, 0, -200, 800]);
  t.deepEqual(row(bs, 'Total Assets'), [1000, 1000, -1200, 800]);
  t.deepEqual(row(bs, 'Total Assets'), row(bs, 'Total Liabilities and Equity'));
  t.end();
});

test('the period and the files are checked', (t) => {
  const later = consolidate([a, b], { from: '2025-06', to: '2026-03' });
  t.equal(row(later.profitAndLoss, 'Sales'), undefined, 'nothing in June on');
  t.deepEqual(
    row(later.balanceSheet, 'Cash')?.slice(0, 2),
    [630000, 450000],
    'balances still carry May'
  );

  const early = { ...b, exportedAt: '2026-01-10T10:00:00.000Z' };
  const warnings = consolidate([a, early], period).warnings.join('\n');
  t.match(warnings, /different days/);
  t.match(warnings, /before the period ended/);

  const dollars = { ...b, company: { ...b.company, currency: 'USD' } };
  t.throws(() => consolidate([a, dollars], period), /different currencies/);
  t.throws(() => consolidate([a, a], period), /added twice/);
  t.end();
});

test('a bad file is refused in plain words', (t) => {
  const bad = (change: (f: GroupFile) => void) => {
    const copy = JSON.parse(JSON.stringify(a)) as GroupFile;
    change(copy);
    return JSON.stringify(copy);
  };
  t.throws(() => parseGroupFile('not json'), /not a group figures file/);
  t.throws(() => parseGroupFile('{"a":1}'), /not a group figures file/);
  t.throws(
    () => parseGroupFile(bad((f) => (f.version = 2))),
    /different version/
  );
  t.throws(
    () => parseGroupFile(bad((f) => (f.accounts[0].months[0][1] = '1,000'))),
    /damaged/
  );
  t.throws(
    () => parseGroupFile(bad((f) => (f.parties[0].accounts[0].account = 'X'))),
    /damaged/
  );
  t.deepEqual(parseGroupFile(JSON.stringify(a)), a);
  t.end();
});

test('the Excel sheet reads back', async (t) => {
  const result = consolidate([a, b, c], period);
  const rows = getStatementMatrix(result.companies, result.profitAndLoss, true);
  const read = await parseXLSX(await generateXLSX([{ name: 'P&L', rows }]));
  t.match(read[0][0], /owner's own use/);
  const sales = read.find((r) => r[0].trim() === 'Sales');
  t.deepEqual(sales?.slice(1), [
    '250000',
    '260000',
    '30000',
    '-230000',
    '310000',
  ]);
});

test('figures saved from a real company', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Beta Traders',
      role: 'Customer',
      gstType: 'Registered Regular',
      gstin: GSTIN.B,
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Walk In', role: 'Customer' })
    .sync();

  const entry = async (
    date: string,
    account: string,
    debit: number,
    credit: number,
    party: string,
    referenceType = 'SalesInvoice',
    reverted = false
  ) =>
    await fyo.doc
      .getNewDoc(ModelNameEnum.AccountingLedgerEntry, {
        date: new Date(`${date}T00:00:00.000Z`),
        account,
        party,
        debit: fyo.pesa(debit),
        credit: fyo.pesa(credit),
        referenceType,
        referenceName: 'TEST',
        reverted,
      })
      .sync();

  await entry('2025-05-02', 'Debtors', 100.1, 0, 'Beta Traders');
  await entry('2025-05-02', 'Sales', 0, 100.1, 'Beta Traders');
  await entry('2025-05-20', 'Debtors', 0.2, 0, 'Walk In');
  await entry('2025-05-20', 'Sales', 0, 0.2, 'Walk In');
  await entry(
    '2025-06-01',
    'Cost of Goods Sold',
    40,
    0,
    'Beta Traders',
    'Shipment'
  );
  await entry('2025-06-01', 'Stock In Hand', 0, 40, 'Beta Traders', 'Shipment');
  await entry('2025-06-01', 'Sales', 0, 999, '', 'SalesInvoice', true);

  const built = await buildGroupFile(fyo, new Date('2026-04-05T10:00:00Z'));
  const read = parseGroupFile(JSON.stringify(built));
  t.deepEqual(read, built, 'survives the round trip');
  t.equal(read.company.name, 'Test Company');
  t.equal(read.company.currency, 'INR');
  t.match(read.company.fiscalYearStart, /^\d{4}-04-01$/);

  const sales = read.accounts.find((x) => x.name === 'Sales')!;
  t.equal(sales.rootType, 'Income');
  t.ok(sales.path.length, 'has its groups');
  t.deepEqual(
    sales.months.map(([m, d, c]) => [m, Number(d), Number(c)]),
    [['2025-05', 0, 100.3]],
    'exact, and the cancelled entry is left out'
  );
  t.deepEqual(
    read.parties.map((p) => [p.name, p.gstin]),
    [['Beta Traders', GSTIN.B]],
    'only parties with a GSTIN or PAN'
  );
  t.deepEqual(
    read.parties[0].accounts.map((x) => x.account),
    ['Debtors', 'Sales'],
    'shipment entries are not dealings'
  );
});

closeTestFyo(fyo, __filename);
