/**
 * Combines group figures files into one Profit and Loss and Balance Sheet.
 * Pure: no database, exact bigint money.
 *
 * - Accounts with the same root type, group path and name (ignoring case and
 *   spaces) are one row.
 * - Each company counts in full. There is no minority interest, associate
 *   or goodwill accounting.
 * - A dealing between two group companies is eliminated only for the amount
 *   both books agree on, the same on both sides, so the Balance Sheet stays
 *   balanced and the group's profit is unchanged. Profit on goods bought
 *   from a group company and still in stock is not removed.
 */
import { t } from 'fyo';
import { DateTime } from 'luxon';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';
import type {
  GroupAccount,
  GroupFile,
  MonthTotal,
  RootType,
} from './groupFile';

const SCALE = DEFAULT_MONEY_SCALE;

export type ManualElimination = {
  debit: string;
  credit: string;
  amount: string;
  note: string;
};

export type ConsolidateOptions = {
  /** 'YYYY-MM', both inclusive. The Balance Sheet is as at the end of `to`. */
  from: string;
  to: string;
  /** Ids of suggested eliminations the user has switched off. */
  off?: Set<string>;
  manual?: ManualElimination[];
};

/**
 * A dealing found between two companies. For `balance`, `seller` is owed
 * money by `buyer`; for `trade`, `seller` sold to `buyer`.
 */
export type Suggestion = {
  id: string;
  kind: 'balance' | 'trade';
  seller: number;
  buyer: number;
  sellerAmount: bigint;
  buyerAmount: bigint;
  /** What both books agree on, and so what can be removed. */
  matched: bigint;
  /** Goods from the seller that the buyer's books put into stock. */
  buyerStock: bigint;
  on: boolean;
};

export type StatementRow = {
  label: string;
  depth: number;
  kind: 'group' | 'account' | 'total';
  /** One per company, then eliminations, then the total. */
  values: bigint[];
};

export type AccountOption = { key: string; label: string; rootType: RootType };

export type Consolidation = {
  companies: string[];
  profitAndLoss: StatementRow[];
  balanceSheet: StatementRow[];
  suggestions: Suggestion[];
  warnings: string[];
};

const normalize = (text: string) => text.replace(/\s+/g, '').toLowerCase();

export function getAccountKey(account: GroupAccount): string {
  return JSON.stringify([
    account.rootType,
    ...account.path.map(normalize),
    normalize(account.name),
  ]);
}

export function listAccounts(files: GroupFile[]): AccountOption[] {
  const options = new Map<string, AccountOption>();
  for (const file of files) {
    for (const account of file.accounts) {
      const key = getAccountKey(account);
      if (options.has(key)) {
        continue;
      }

      const parent = account.path.at(-1);
      options.set(key, {
        key,
        label: parent ? `${account.name} (${parent})` : account.name,
        rootType: account.rootType,
      });
    }
  }
  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function formatAmount(units: bigint): string {
  // At least two decimals, without the trailing zeros of the store scale.
  return unitsToDecimal(units, SCALE).replace(/(\.\d\d\d*?)0+$/, '$1');
}

const getPan = (gstin: string, pan: string) =>
  gstin.length === 15 ? gstin.slice(2, 12) : pan;

const isDebitNature = (rootType: RootType) =>
  rootType === 'Asset' || rootType === 'Expense';

const isProfitAccount = (rootType: RootType) =>
  rootType === 'Income' || rootType === 'Expense';

/** Debit minus credit of the months that pass the test. */
function net(months: MonthTotal[], include: (month: string) => boolean) {
  let total = 0n;
  for (const [month, debit, credit] of months) {
    if (include(month)) {
      total += unitsFromDecimal(debit, SCALE) - unitsFromDecimal(credit, SCALE);
    }
  }
  return total;
}

function checkFiles(files: GroupFile[]) {
  const currencies = [...new Set(files.map((f) => f.company.currency))];
  if (currencies.length > 1) {
    throw new Error(
      t`These companies keep books in different currencies (${currencies.join(
        ', '
      )}), so they cannot be added together.`
    );
  }

  const seen = new Set<string>();
  for (const { company } of files) {
    const id = `${normalize(company.name)}|${company.gstin}`;
    if (seen.has(id)) {
      throw new Error(t`${company.name} has been added twice.`);
    }
    seen.add(id);
  }
}

function getWarnings(files: GroupFile[], from: string, to: string) {
  const warnings: string[] = [];
  const dates = files.map((f) => DateTime.fromISO(f.exportedAt).toISODate());
  if (new Set(dates).size > 1) {
    const list = files
      .map((f, i) => `${f.company.name}: ${dates[i]}`)
      .join(', ');
    warnings.push(
      t`The figures were saved on different days, so the companies may not agree with each other (${list}).`
    );
  }

  const periodEnd = DateTime.fromISO(`${to}-01`).endOf('month').toISODate();
  files.forEach((file, i) => {
    const { name } = file.company;
    if (dates[i] < periodEnd) {
      warnings.push(
        t`${name}: the figures were saved on ${dates[i]}, before the period ended. Later entries are missing.`
      );
    }

    const covered = file.accounts.some((a) =>
      a.months.some(([month]) => month >= from && month <= to)
    );
    if (!covered) {
      warnings.push(t`${name}: there are no entries in the chosen months.`);
    }

    const whole = file.accounts.reduce(
      (sum, a) => sum + net(a.months, () => true),
      0n
    );
    if (whole !== 0n) {
      warnings.push(
        t`${name}: the debits and credits are not equal, so the Balance Sheet will not balance.`
      );
    }

    if (!getPan(file.company.gstin, file.company.pan)) {
      warnings.push(
        t`${name} has no GSTIN or PAN, so other companies' dealings with it cannot be found.`
      );
    }
  });

  const starts = new Set(
    files.map((f) => f.company.fiscalYearStart.slice(5)).filter(Boolean)
  );
  if (starts.size > 1) {
    warnings.push(t`The companies do not start their year on the same date.`);
  }

  return warnings;
}

/**
 * Which company in the set each party of each company is, by GSTIN first and
 * then by PAN when only one company has that PAN.
 */
function matchParties(files: GroupFile[], warnings: string[]) {
  return files.map((file, self) => {
    const matches: number[] = [];
    for (const party of file.parties) {
      const pan = getPan(party.gstin, party.pan);
      let found = files.findIndex(
        (f) => !!party.gstin && f.company.gstin === party.gstin
      );

      if (found === -1 && pan) {
        const samePan = files.flatMap((f, i) =>
          getPan(f.company.gstin, f.company.pan) === pan ? [i] : []
        );
        if (samePan.length === 1) {
          found = samePan[0];
        } else if (samePan.length > 1 && !samePan.includes(self)) {
          warnings.push(
            t`${file.company.name}: the party "${party.name}" has a PAN used by more than one company here, so its dealings were not matched. Put the right GSTIN on the party.`
          );
        }
      }

      matches.push(found === self ? -1 : found);
    }
    return matches;
  });
}

/** One company's dealings with another, per account, as debit minus credit. */
function getDealings(
  file: GroupFile,
  matches: number[],
  other: number,
  include: (account: GroupAccount) => boolean,
  inPeriod: (month: string) => boolean
): Map<string, bigint> {
  const accounts = new Map(file.accounts.map((a) => [a.name, a]));
  const totals = new Map<string, bigint>();
  file.parties.forEach((party, i) => {
    if (matches[i] !== other) {
      return;
    }

    for (const entry of party.accounts) {
      const account = accounts.get(entry.account)!;
      if (!include(account)) {
        continue;
      }

      const key = getAccountKey(account);
      totals.set(key, (totals.get(key) ?? 0n) + net(entry.months, inPeriod));
    }
  });
  return totals;
}

const sum = (values: Iterable<bigint>) =>
  [...values].reduce((a, b) => a + b, 0n);

const abs = (value: bigint) => (value < 0n ? -value : value);

/** The amount both sides show: nothing if they are on opposite sides. */
function getMatched(a: bigint, b: bigint): bigint {
  if (a > 0n !== b > 0n || a === 0n || b === 0n) {
    return 0n;
  }
  return abs(a) < abs(b) ? a : b;
}

/**
 * Shares `amount` over accounts that lean the same way, largest first. Their
 * sum is at least the net, which is at least the matched amount.
 */
function allocate(totals: Map<string, bigint>, amount: bigint) {
  const sign = amount < 0n ? -1n : 1n;
  let left = abs(amount);
  const shares: [string, bigint][] = [];
  const sameSide = [...totals]
    .map(([key, value]) => [key, value * sign] as [string, bigint])
    .filter(([, value]) => value > 0n)
    .sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0));

  for (const [key, value] of sameSide) {
    const share = value < left ? value : left;
    if (share === 0n) {
      break;
    }
    shares.push([key, share * sign]);
    left -= share;
  }
  return shares;
}

function addTo(map: Map<string, bigint>, key: string, value: bigint) {
  map.set(key, (map.get(key) ?? 0n) + value);
}

/**
 * Suggestions for every ordered pair of companies, and the eliminations
 * (debit minus credit per account) of those switched on.
 */
function eliminate(
  files: GroupFile[],
  { from, to, off }: ConsolidateOptions,
  warnings: string[]
) {
  const matches = matchParties(files, warnings);
  const eliminations = new Map<string, bigint>();
  const suggestions: Suggestion[] = [];
  const ids = files.map(
    (f) => `${normalize(f.company.name)}|${f.company.gstin}`
  );
  const upTo = (month: string) => month <= to;
  const within = (month: string) => month >= from && month <= to;

  files.forEach((sellerFile, seller) => {
    files.forEach((buyerFile, buyer) => {
      if (seller === buyer) {
        return;
      }

      const sides = (
        sellerHas: (a: GroupAccount) => boolean,
        buyerHas: (a: GroupAccount) => boolean,
        period: (month: string) => boolean
      ) => [
        getDealings(sellerFile, matches[seller], buyer, sellerHas, period),
        getDealings(buyerFile, matches[buyer], seller, buyerHas, period),
      ];

      const add = (
        kind: Suggestion['kind'],
        [sellerSide, buyerSide]: Map<string, bigint>[],
        sellerSign: bigint,
        buyerStock: bigint
      ) => {
        // Turn debit-minus-credit into positive "owes" or "sold".
        const sellerAmount = sum(sellerSide.values()) * sellerSign;
        const buyerAmount = sum(buyerSide.values()) * -sellerSign;
        if (!sellerAmount && !buyerAmount && !buyerStock) {
          return;
        }

        const id = `${kind}:${ids[seller]}>${ids[buyer]}`;
        const matched = getMatched(sellerAmount, buyerAmount);
        const on = !!matched && !off?.has(id);
        suggestions.push({
          id,
          kind,
          seller,
          buyer,
          sellerAmount,
          buyerAmount,
          matched,
          buyerStock,
          on,
        });

        if (!on) {
          return;
        }

        const shares = [
          ...allocate(sellerSide, matched * sellerSign),
          ...allocate(buyerSide, matched * -sellerSign),
        ];
        for (const [key, value] of shares) {
          addTo(eliminations, key, -value);
        }
      };

      // Receivable in the seller against payable in the buyer.
      add(
        'balance',
        sides(
          (a) => a.accountType === 'Receivable',
          (a) => a.accountType === 'Payable',
          upTo
        ),
        1n,
        0n
      );

      // Income in the seller against expense in the buyer.
      const stock = getDealings(
        buyerFile,
        matches[buyer],
        seller,
        (a) =>
          a.accountType === 'Stock' ||
          a.accountType === 'Stock Received But Not Billed',
        within
      );
      const trade = sides(
        (a) => a.rootType === 'Income',
        (a) => a.rootType === 'Expense',
        within
      );
      // Stock alone is not a dealing unless the seller shows a sale.
      const sold = sum(trade[0].values());
      add('trade', trade, -1n, sold ? sum(stock.values()) : 0n);
    });
  });

  return { suggestions, eliminations };
}

function addManual(
  eliminations: Map<string, bigint>,
  manual: ManualElimination[],
  files: GroupFile[],
  warnings: string[]
) {
  const known = new Set(listAccounts(files).map((a) => a.key));
  for (const line of manual) {
    if (!known.has(line.debit) || !known.has(line.credit)) {
      warnings.push(
        t`A manual elimination of ${line.amount} was left out because its account is not in these files.`
      );
      continue;
    }

    const amount = unitsFromDecimal(line.amount, SCALE);
    addTo(eliminations, line.debit, amount);
    addTo(eliminations, line.credit, -amount);
  }
}

type Node = {
  label: string;
  rootType: RootType;
  key?: string;
  /** Debit minus credit per company; only on accounts. */
  own?: bigint[];
  children: Map<string, Node>;
};

function getTree(files: GroupFile[], { from, to }: ConsolidateOptions) {
  const roots = new Map<string, Node>();
  files.forEach((file, company) => {
    for (const account of file.accounts) {
      const { rootType } = account;
      const value = net(account.months, (month) =>
        isProfitAccount(rootType) ? month >= from && month <= to : month <= to
      );

      let level = roots;
      for (const name of account.path) {
        const id = `group:${rootType}:${normalize(name)}`;
        const group =
          level.get(id) ??
          ({ label: name, rootType, children: new Map() } as Node);
        level.set(id, group);
        level = group.children;
      }

      const id = `account:${rootType}:${normalize(account.name)}`;
      const node: Node = level.get(id) ?? {
        label: account.name,
        rootType,
        key: getAccountKey(account),
        own: files.map(() => 0n),
        children: new Map(),
      };
      level.set(id, node);
      node.own![company] += value;
    }
  });
  return roots;
}

const addValues = (a: bigint[], b: bigint[]) => a.map((v, i) => v + b[i]);

/**
 * The rows under one root type, parents before children, leaving out rows
 * that are nil in every column, and the column totals.
 */
function getSection(
  roots: Map<string, Node>,
  rootType: RootType,
  eliminations: Map<string, bigint>,
  companies: number
) {
  const sign = isDebitNature(rootType) ? 1n : -1n;
  const zero = () => Array<bigint>(companies + 2).fill(0n);

  const walk = (node: Node, depth: number) => {
    let values = zero();
    const below: StatementRow[] = [];
    if (node.own) {
      const own = node.own.map((v) => v * sign);
      const eliminated = (eliminations.get(node.key!) ?? 0n) * sign;
      values = [...own, eliminated, sum(own) + eliminated];
    }

    for (const child of node.children.values()) {
      const result = walk(child, depth + 1);
      values = addValues(values, result.values);
      below.push(...result.rows);
    }

    const kind = node.own ? 'account' : 'group';
    const row: StatementRow = { label: node.label, depth, kind, values };
    const nil = values.every((v) => !v) && !below.length;
    return { values, rows: nil ? [] : [row, ...below] };
  };

  let total = zero();
  const rows: StatementRow[] = [];
  for (const node of roots.values()) {
    if (node.rootType !== rootType) {
      continue;
    }

    const result = walk(node, 0);
    total = addValues(total, result.values);
    rows.push(...result.rows);
  }
  return { rows, total };
}

const totalRow = (label: string, values: bigint[]): StatementRow => ({
  label,
  depth: 0,
  kind: 'total',
  values,
});

export function consolidate(
  files: GroupFile[],
  options: ConsolidateOptions
): Consolidation {
  checkFiles(files);
  const { from, to } = options;
  if (from > to) {
    throw new Error(t`The "From" month is after the "To" month.`);
  }

  const warnings = getWarnings(files, from, to);
  const { suggestions, eliminations } = eliminate(files, options, warnings);
  addManual(eliminations, options.manual ?? [], files, warnings);

  const roots = getTree(files, options);
  const section = (rootType: RootType) =>
    getSection(roots, rootType, eliminations, files.length);

  const income = section('Income');
  const expense = section('Expense');
  const profitAndLoss = [
    ...income.rows,
    totalRow(t`Total Income`, income.total),
    ...expense.rows,
    totalRow(t`Total Expense`, expense.total),
    totalRow(
      t`Profit (or loss, if negative)`,
      income.total.map((v, i) => v - expense.total[i])
    ),
  ];

  // Profit not yet closed to capital: all income less expense up to `to`.
  const profitKeys = new Set(
    listAccounts(files)
      .filter((a) => isProfitAccount(a.rootType))
      .map((a) => a.key)
  );
  const earned = files.map(
    (file) =>
      -file.accounts
        .filter((a) => isProfitAccount(a.rootType))
        .reduce((total, a) => total + net(a.months, (m) => m <= to), 0n)
  );
  const earnedEliminated = -sum(
    [...eliminations].filter(([k]) => profitKeys.has(k)).map(([, v]) => v)
  );
  const profit = [...earned, earnedEliminated, sum(earned) + earnedEliminated];

  const assets = section('Asset');
  const liabilities = section('Liability');
  const equity = section('Equity');
  const totalEquity = addValues(equity.total, profit);
  const balanceSheet = [
    ...assets.rows,
    totalRow(t`Total Assets`, assets.total),
    ...liabilities.rows,
    totalRow(t`Total Liabilities`, liabilities.total),
    ...equity.rows,
    totalRow(t`Profit not yet moved to capital`, profit),
    totalRow(t`Total Equity`, totalEquity),
    totalRow(
      t`Total Liabilities and Equity`,
      addValues(liabilities.total, totalEquity)
    ),
  ];

  return {
    companies: files.map((f) => f.company.name),
    profitAndLoss,
    balanceSheet,
    suggestions,
    warnings,
  };
}
