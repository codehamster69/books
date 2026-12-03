import type { Fyo } from 'fyo';
import { getCostCenterTree } from 'models/baseModels/CostCenter/CostCenter';
import { ModelNameEnum } from 'models/types';

const round = (value: number) => Math.round(value * 100) / 100 || 0;

function dayAfter(date: string) {
  const value = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export interface PeriodOptions {
  /** `YYYY-MM-DD`, both days included */
  fromDate: string;
  toDate: string;
}

export interface AccountActual {
  account: string;
  rootType: 'Income' | 'Expense';
  costCenter: string;
  /** Income as credit less debit, expense as debit less credit */
  amount: number;
}

/**
 * Income and expense posted in a period, per account and cost centre.
 * Entries with no cost centre come back with costCenter ''.
 */
export async function getCostCenterActuals(
  fyo: Fyo,
  options: PeriodOptions & { costCenters?: string[] }
): Promise<AccountActual[]> {
  const accounts = (await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: ['name', 'rootType'],
    filters: { rootType: ['in', ['Income', 'Expense']], isGroup: false },
  })) as { name: string; rootType: 'Income' | 'Expense' }[];
  const rootTypes = new Map(accounts.map((a) => [a.name, a.rootType]));
  if (!rootTypes.size) {
    return [];
  }

  const filters: Record<string, unknown> = {
    reverted: false,
    account: ['in', [...rootTypes.keys()]],
    date: ['>=', options.fromDate],
  };
  if (options.costCenters) {
    filters.costCenter = ['in', options.costCenters];
  }
  const entries = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'costCenter', 'debit', 'credit', 'date'],
    filters: filters as never,
  })) as {
    account: string;
    costCenter: string | null;
    debit: string | number;
    credit: string | number;
    date: string;
  }[];

  const end = dayAfter(options.toDate);
  const totals = new Map<string, AccountActual>();
  for (const entry of entries) {
    if (String(entry.date).slice(0, 10) >= end) {
      continue;
    }
    const rootType = rootTypes.get(entry.account)!;
    const costCenter = entry.costCenter ?? '';
    const key = `${entry.account}\u0000${costCenter}`;
    const debitLessCredit = fyo
      .pesa(entry.debit ?? 0)
      .sub(fyo.pesa(entry.credit ?? 0)).float;
    const row = totals.get(key) ?? {
      account: entry.account,
      rootType,
      costCenter,
      amount: 0,
    };
    row.amount += rootType === 'Expense' ? debitLessCredit : -debitLessCredit;
    totals.set(key, row);
  }
  return [...totals.values()]
    .map((row) => ({ ...row, amount: round(row.amount) }))
    .filter((row) => row.amount !== 0);
}

export interface CostCenterSummaryRow {
  costCenter: string;
  parent: string;
  isGroup: boolean;
  depth: number;
  income: number;
  expense: number;
  net: number;
}

/**
 * Income, expense and profit per cost centre, groups including the cost
 * centres under them, in tree order. Entries without a cost centre are
 * the last row, named ''.
 */
export async function getCostCenterSummary(
  fyo: Fyo,
  options: PeriodOptions
): Promise<CostCenterSummaryRow[]> {
  const centers = (await fyo.db.getAllRaw(ModelNameEnum.CostCenter, {
    fields: ['name', 'parentCostCenter', 'isGroup'],
    orderBy: 'name',
    order: 'asc',
  })) as { name: string; parentCostCenter: string | null; isGroup: unknown }[];
  const actuals = await getCostCenterActuals(fyo, options);

  const own = new Map<string, { income: number; expense: number }>();
  for (const row of actuals) {
    const totals = own.get(row.costCenter) ?? { income: 0, expense: 0 };
    if (row.rootType === 'Income') {
      totals.income += row.amount;
    } else {
      totals.expense += row.amount;
    }
    own.set(row.costCenter, totals);
  }

  const known = new Set(centers.map((c) => c.name));
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const center of centers) {
    const parent = center.parentCostCenter;
    if (parent && known.has(parent)) {
      children.set(parent, [...(children.get(parent) ?? []), center.name]);
    } else {
      roots.push(center.name);
    }
  }
  const byName = new Map(centers.map((c) => [c.name, c]));

  const rows: CostCenterSummaryRow[] = [];
  const visit = (name: string, depth: number, seen: Set<string>) => {
    if (seen.has(name)) {
      return { income: 0, expense: 0 };
    }
    seen.add(name);
    const totals = { ...(own.get(name) ?? { income: 0, expense: 0 }) };
    const row: CostCenterSummaryRow = {
      costCenter: name,
      parent: byName.get(name)?.parentCostCenter ?? '',
      isGroup: !!byName.get(name)?.isGroup,
      depth,
      income: 0,
      expense: 0,
      net: 0,
    };
    rows.push(row);
    for (const child of children.get(name) ?? []) {
      const sub = visit(child, depth + 1, seen);
      totals.income += sub.income;
      totals.expense += sub.expense;
    }
    row.income = round(totals.income);
    row.expense = round(totals.expense);
    row.net = round(totals.income - totals.expense);
    return totals;
  };
  const seen = new Set<string>();
  for (const root of roots) {
    visit(root, 0, seen);
  }

  const unallocated = own.get('');
  if (unallocated) {
    rows.push({
      costCenter: '',
      parent: '',
      isGroup: false,
      depth: 0,
      income: round(unallocated.income),
      expense: round(unallocated.expense),
      net: round(unallocated.income - unallocated.expense),
    });
  }
  return rows;
}

export interface BudgetLine {
  account: string;
  rootType: 'Income' | 'Expense';
  budget: number;
  actual: number;
  /** Actual less budget: over budget when positive for an expense */
  variance: number;
  /** Actual as a percent of budget, or null with no budget */
  used: number | null;
}

/** Each budgeted account with what was actually posted in the budget's period. */
export async function getBudgetVsActual(
  fyo: Fyo,
  budgetName: string
): Promise<BudgetLine[]> {
  const budget = await fyo.doc.getDoc(ModelNameEnum.Budget, budgetName);
  const day = (value: unknown) =>
    value instanceof Date
      ? value.toISOString().slice(0, 10)
      : String(value ?? '').slice(0, 10);
  const costCenter = budget.costCenter as string | undefined;
  const actuals = await getCostCenterActuals(fyo, {
    fromDate: day(budget.fromDate),
    toDate: day(budget.toDate),
    costCenters: costCenter
      ? await getCostCenterTree(fyo, costCenter)
      : undefined,
  });

  const actualByAccount = new Map<string, number>();
  for (const row of actuals) {
    actualByAccount.set(
      row.account,
      (actualByAccount.get(row.account) ?? 0) + row.amount
    );
  }
  const rootTypes = new Map(actuals.map((a) => [a.account, a.rootType]));

  const lines: BudgetLine[] = [];
  for (const row of (budget.accounts ?? []) as {
    account?: string;
    amount?: { float: number };
  }[]) {
    const account = String(row.account);
    const planned = round(row.amount?.float ?? 0);
    const actual = round(actualByAccount.get(account) ?? 0);
    const rootType =
      rootTypes.get(account) ??
      ((await fyo.getValue(ModelNameEnum.Account, account, 'rootType')) as
        | 'Income'
        | 'Expense');
    lines.push({
      account,
      rootType,
      budget: planned,
      actual,
      variance: round(actual - planned),
      used: planned ? Math.round((actual / planned) * 1000) / 10 : null,
    });
  }
  return lines;
}
