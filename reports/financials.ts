import { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromParts,
  unitsToNumber,
} from 'utils/exactMoney';

/**
 * Shared account classification and balances for the Cash Flow and Ratio
 * Analysis reports. Groups are recognised by the default Indian chart of
 * accounts names (as Tally's primary groups), with account types as a
 * fallback for renamed or custom charts.
 */

export type AccountMeta = {
  name: string;
  rootType: string;
  accountType: string;
  isGroup: boolean;
  ancestors: string[];
};

export type CashFlowSection = 'operating' | 'investing' | 'financing';

export async function getAccountMeta(
  fyo: Fyo
): Promise<Map<string, AccountMeta>> {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: ['name', 'rootType', 'accountType', 'parentAccount', 'isGroup'],
  })) as {
    name: string;
    rootType: string;
    accountType: string | null;
    parentAccount: string | null;
    isGroup: number | boolean;
  }[];

  const parents = new Map(rows.map((r) => [r.name, r.parentAccount]));
  const meta = new Map<string, AccountMeta>();
  for (const row of rows) {
    const ancestors: string[] = [];
    let parent = row.parentAccount;
    while (parent && !ancestors.includes(parent)) {
      ancestors.push(parent);
      parent = parents.get(parent) ?? null;
    }

    meta.set(row.name, {
      name: row.name,
      rootType: row.rootType,
      accountType: row.accountType ?? '',
      isGroup: !!row.isGroup,
      ancestors,
    });
  }
  return meta;
}

function under(account: AccountMeta | undefined, ...groups: string[]) {
  return !!account && groups.some((g) => account.ancestors.includes(g));
}

export function isCashAccount(account: AccountMeta | undefined): boolean {
  return (
    !!account &&
    !account.isGroup &&
    (account.accountType === 'Cash' || account.accountType === 'Bank')
  );
}

export function isFixedAsset(account: AccountMeta | undefined): boolean {
  return (
    under(account, 'Fixed Assets', 'Investments') ||
    [
      'Fixed Asset',
      'Accumulated Depreciation',
      'Capital Work in Progress',
    ].includes(account?.accountType ?? '')
  );
}

export function isLoan(account: AccountMeta | undefined): boolean {
  return under(account, 'Loans (Liabilities)');
}

export function isCapital(account: AccountMeta | undefined): boolean {
  return account?.rootType === 'Equity' || under(account, 'Capital Account');
}

export function isCurrentAsset(account: AccountMeta | undefined): boolean {
  if (!account || account.rootType !== 'Asset' || isFixedAsset(account)) {
    return false;
  }
  return (
    under(account, 'Current Assets') ||
    ['Cash', 'Bank', 'Receivable', 'Stock'].includes(account.accountType)
  );
}

export function isCurrentLiability(account: AccountMeta | undefined): boolean {
  if (!account || account.rootType !== 'Liability') {
    return false;
  }
  if (isLoan(account) || isCapital(account)) {
    return false;
  }
  return (
    under(account, 'Current Liabilities') ||
    ['Payable', 'Tax'].includes(account.accountType)
  );
}

export function isStock(account: AccountMeta | undefined): boolean {
  return account?.accountType === 'Stock' || under(account, 'Stock Assets');
}

export function isDirectIncome(account: AccountMeta | undefined): boolean {
  return (
    account?.rootType === 'Income' &&
    (under(account, 'Direct Income') || account.name === 'Direct Income')
  );
}

export function isDirectExpense(account: AccountMeta | undefined): boolean {
  return (
    account?.rootType === 'Expense' &&
    (under(account, 'Direct Expenses') ||
      account.accountType === 'Cost of Goods Sold')
  );
}

export function getCashFlowSection(
  account: AccountMeta | undefined
): CashFlowSection {
  if (isFixedAsset(account)) {
    return 'investing';
  }
  if (isLoan(account) || isCapital(account)) {
    return 'financing';
  }
  return 'operating';
}

export function getMoneyScale(fyo: Fyo): number {
  const store = fyo.pesa(0).store;
  const dot = store.indexOf('.');
  return dot === -1 ? DEFAULT_MONEY_SCALE : store.length - dot - 1;
}

/** "To Date" is inclusive; ledger ranges are half-open, so add a day. */
export function dayAfter(isoDate: string): string {
  return DateTime.fromISO(isoDate).plus({ days: 1 }).toISODate()!;
}

/**
 * Net balance (debit minus credit) per account for each range. Ranges are
 * half-open [fromDate, toDate) and must not overlap: an entry is counted in
 * the first range that contains it.
 */
export async function getNetBalances(
  fyo: Fyo,
  ranges: { fromDate: string; toDate: string }[]
): Promise<Map<string, number>[]> {
  const scale = getMoneyScale(fyo);
  const totals = await fyo.db.getLedgerTotals(ranges, scale);
  const units = ranges.map(() => new Map<string, bigint>());
  for (const row of totals) {
    const map = units[row.bucket];
    if (!map) {
      continue;
    }
    const debit = unitsFromParts(row.debitWhole, row.debitFrac, scale);
    const credit = unitsFromParts(row.creditWhole, row.creditFrac, scale);
    map.set(row.account, (map.get(row.account) ?? 0n) + debit - credit);
  }

  return units.map(
    (map) =>
      new Map(
        [...map.entries()].map(([account, value]) => [
          account,
          unitsToNumber(value, scale),
        ])
      )
  );
}

export function sumWhere(
  balances: Map<string, number>,
  meta: Map<string, AccountMeta>,
  predicate: (account: AccountMeta | undefined) => boolean
): number {
  let total = 0;
  for (const [name, value] of balances) {
    if (predicate(meta.get(name))) {
      total += value;
    }
  }
  return Math.round(total * 100) / 100;
}
