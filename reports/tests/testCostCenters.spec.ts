import { Doc } from 'fyo/model/doc';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { getCostCenterTree } from 'models/baseModels/CostCenter/CostCenter';
import { ModelNameEnum } from 'models/types';
import {
  getBudgetVsActual,
  getCostCenterSummary,
} from 'reports/CostCenter/costCenterData';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';

/**
 * Cost centres: income and expense tagged by voucher (invoice, payment) or
 * by journal line, rolled up through group cost centres, and budgets per
 * account compared with what was posted.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const period = { fromDate: '2026-04-01', toDate: '2027-03-31' };

async function rejects(t: test.Test, doc: Doc, pattern: RegExp, msg: string) {
  try {
    await doc.sync();
    t.fail(msg);
  } catch (error) {
    t.match(String(error), pattern, msg);
  }
}

async function ledger(name: string) {
  return (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'costCenter', 'debit', 'credit', 'reverted'],
    filters: { referenceName: name },
    orderBy: 'name',
    order: 'asc',
  })) as {
    account: string;
    costCenter: string | null;
    debit: string;
    credit: string;
    reverted: number;
  }[];
}

async function journal(
  date: string,
  lines: [string, number, number, string?][]
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    date,
    accounts: lines.map(([account, debit, credit, costCenter]) => ({
      account,
      debit: fyo.pesa(debit),
      credit: fyo.pesa(credit),
      costCenter,
    })),
  });
  await doc.sync();
  await doc.submit();
  return doc;
}

test('cost centres form a tree', async (t) => {
  await (
    await fyo.doc.getDoc(ModelNameEnum.AccountingSettings)
  ).setAndSync('enableCostCenters', true);
  for (const [name, parentCostCenter, isGroup] of [
    ['Branches', null, true],
    ['Mumbai', 'Branches', false],
    ['Pune', 'Branches', false],
    ['Projects', null, false],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.CostCenter, { name, parentCostCenter, isGroup })
      .sync();
  }
  t.deepEqual(
    await getCostCenterTree(fyo, 'Branches'),
    ['Branches', 'Mumbai', 'Pune'],
    'a group and the cost centres under it'
  );

  const branches = await fyo.doc.getDoc(ModelNameEnum.CostCenter, 'Branches');
  await branches.set('parentCostCenter', 'Mumbai');
  await rejects(t, branches, /cannot sit under itself/, 'no loops');
});

let invoice: Invoice;

test('an invoice tags its income, not the debtor', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Consulting',
      rate: fyo.pesa(1000),
      incomeAccount: 'Sales',
      itemType: 'Service',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Client', role: 'Customer' })
    .sync();
  invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Client',
    account: 'Debtors',
    date: '2026-05-10',
    costCenter: 'Mumbai',
    items: [{ item: 'Consulting', quantity: 1, rate: fyo.pesa(1000) }],
  }) as Invoice;
  await invoice.sync();
  await invoice.submit();
  const rows = await ledger(invoice.name!);
  t.deepEqual(
    rows.map((r) => [r.account, r.costCenter ?? '']),
    [
      ['Debtors', ''],
      ['Sales', 'Mumbai'],
    ],
    'income carries the cost centre'
  );
});

test('journal lines carry their own cost centres', async (t) => {
  const split = await journal('2026-06-01', [
    ['Marketing Expenses', 300, 0, 'Pune'],
    ['Marketing Expenses', 200, 0, 'Mumbai'],
    ['Cash', 0, 500],
  ]);
  const rows = await ledger(split.name!);
  t.deepEqual(
    rows.map((r) => [r.account, r.costCenter ?? '', Number(r.debit)]),
    [
      ['Marketing Expenses', 'Pune', 300],
      ['Marketing Expenses', 'Mumbai', 200],
      ['Cash', '', 0],
    ],
    'one ledger line per cost centre'
  );

  await journal('2026-06-02', [
    ['Legal Expenses', 100, 0],
    ['Cash', 0, 100],
  ]);
  const cancelled = await journal('2026-06-03', [
    ['Legal Expenses', 999, 0, 'Projects'],
    ['Cash', 0, 999],
  ]);
  await cancelled.cancel();
  const reversed = await ledger(cancelled.name!);
  t.ok(
    reversed.filter((r) => r.costCenter === 'Projects').length === 2,
    'the reversal keeps the cost centre'
  );
});

test('summary rolls cost centres up into groups', async (t) => {
  const rows = await getCostCenterSummary(fyo, period);
  t.deepEqual(
    rows.map((r) => [r.costCenter, r.depth, r.income, r.expense, r.net]),
    [
      ['Branches', 0, 1000, 500, 500],
      ['Mumbai', 1, 1000, 200, 800],
      ['Pune', 1, 0, 300, -300],
      ['Projects', 0, 0, 0, 0],
      ['', 0, 0, 100, -100],
    ],
    'groups include children; cancelled entries drop out; untagged last'
  );
});

test('a return keeps the cost centre', async (t) => {
  const ret = (await invoice.getReturnDoc()) as Invoice;
  await ret.set('date', new Date('2026-07-01'));
  await ret.sync();
  await ret.submit();
  t.equal(ret.costCenter, 'Mumbai');
  const rows = await getCostCenterSummary(fyo, period);
  t.equal(rows.find((r) => r.costCenter === 'Mumbai')?.income, 0);
});

test('budget vs actual', async (t) => {
  const bad = fyo.doc.getNewDoc(ModelNameEnum.Budget, {
    name: 'Bad',
    ...period,
    accounts: [{ account: 'Cash', amount: fyo.pesa(10) }],
  });
  await rejects(t, bad, /income or expense account/, 'only P&L accounts');
  const twice = fyo.doc.getNewDoc(ModelNameEnum.Budget, {
    name: 'Twice',
    ...period,
    accounts: [
      { account: 'Sales', amount: fyo.pesa(10) },
      { account: 'Sales', amount: fyo.pesa(20) },
    ],
  });
  await rejects(t, twice, /listed twice/, 'each account once');

  const budget = fyo.doc.getNewDoc(ModelNameEnum.Budget, {
    name: 'Branches FY27',
    ...period,
    costCenter: 'Branches',
    accounts: [
      { account: 'Marketing Expenses', amount: fyo.pesa(400) },
      { account: 'Legal Expenses', amount: fyo.pesa(50) },
    ],
  });
  await budget.sync();
  t.equal((budget.total as { float: number }).float, 450, 'total');
  const lines = await getBudgetVsActual(fyo, 'Branches FY27');
  t.deepEqual(
    lines.map((l) => [l.account, l.budget, l.actual, l.variance, l.used]),
    [
      ['Marketing Expenses', 400, 500, 100, 125],
      ['Legal Expenses', 50, 0, -50, 0],
    ],
    'Mumbai and Pune count for Branches; untagged legal fees do not'
  );

  const company = fyo.doc.getNewDoc(ModelNameEnum.Budget, {
    name: 'Company FY27',
    ...period,
    accounts: [{ account: 'Legal Expenses', amount: fyo.pesa(50) }],
  });
  await company.sync();
  const [legal] = await getBudgetVsActual(fyo, 'Company FY27');
  t.equal(legal.actual, 100, 'a company budget counts everything');
});

closeTestFyo(fyo, __filename);
