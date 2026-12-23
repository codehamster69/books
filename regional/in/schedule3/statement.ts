/**
 * Figures of the Schedule III Balance Sheet and Statement of Profit and Loss
 * for a financial year and the one before it.
 *
 * Money is held as exact integer units. A balance is debit minus credit; a
 * line's figure takes the sign of its side. Profit of all years is part of
 * Reserves and surplus, so the two sides of the Balance Sheet always agree.
 */
import { Fyo, t } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import {
  AccountMeta,
  dayAfter,
  getAccountMeta,
  getMoneyScale,
  getNetBalances,
} from 'reports/financials';
import { unitsFromDecimal, unitsToDecimal } from 'utils/exactMoney';
import {
  ageBalance,
  AgeingItem,
  PAYABLE_BUCKETS,
  RECEIVABLE_BUCKETS,
} from './ageing';
import { classify, Target } from './classify';
import { LineKey, LINES, LINE_MAP, Section } from './lines';
import { localDay } from 'utils/localDay';

/** Figures for the current year and the previous one */
export type Pair = [current: bigint, previous: bigint];

export type Row = { label: string; amounts: Pair };

export type Period = { start: string; end: string };

export type PayableAgeing = { unbilled: Pair; buckets: Pair[] };

export type ScheduleData = {
  scale: number;
  periods: [current: Period, previous: Period];
  lines: Record<LineKey, Pair>;
  breakup: Record<LineKey, Row[]>;
  receivableAgeing: Pair[];
  payableAgeing: { msme: PayableAgeing; others: PayableAgeing };
  /** Part of the ageing not expected within 12 months, so non-current */
  laterReceivables: Pair;
  laterPayables: Pair;
  /** Accounts whose line was a guess, or could not be fully worked out */
  check: { account: string; reason: string }[];
};

/**
 * Three dates are used throughout: the start of the previous year (0), and
 * the ends of the previous (1) and current (2) years.
 */
type Triple = [bigint, bigint, bigint];

type Entry = {
  account: string;
  party: string | null;
  date: string;
  debit: string;
  credit: string;
  referenceType: string | null;
  referenceName: string | null;
};

type Bill = { due: string };

type Trade = 'receivable' | 'payable';

const zero = (): Triple => [0n, 0n, 0n];
const toPair = (v: Triple): Pair => [v[2], v[1]];
const DATES = [0, 1, 2] as const;

export function getPeriods(
  fiscalYearStart: Date | string | undefined,
  year: number
): [Period, Period] {
  // Read off the settings, the date may still be text.
  const from = fiscalYearStart ? new Date(fiscalYearStart) : undefined;
  const start = DateTime.local(
    year,
    from ? from.getMonth() + 1 : 4,
    from ? from.getDate() : 1
  );
  const period = (from: DateTime) => ({
    start: from.toISODate(),
    end: from.plus({ years: 1 }).minus({ days: 1 }).toISODate(),
  });
  return [period(start), period(start.minus({ years: 1 }))];
}

class Rows {
  lines = new Map<LineKey, Map<string, Triple>>();

  add(line: LineKey, label: string, date: number, amount: bigint) {
    const rows = this.lines.get(line) ?? new Map<string, Triple>();
    const values = rows.get(label) ?? zero();
    values[date] += amount;
    rows.set(label, values);
    this.lines.set(line, rows);
  }

  total(line: LineKey, date: number): bigint {
    let total = 0n;
    for (const values of this.lines.get(line)?.values() ?? []) {
      total += values[date];
    }
    return total;
  }

  /** Adds a balance (debit minus credit) with the sign of the line's side */
  addBalance(line: LineKey, label: string, date: number, balance: bigint) {
    this.add(line, label, date, LINE_MAP[line].sign === 1 ? -balance : balance);
  }
}

export async function getScheduleData(
  fyo: Fyo,
  year: number
): Promise<ScheduleData> {
  const scale = getMoneyScale(fyo);
  const periods = getPeriods(
    fyo.singles.AccountingSettings?.fiscalYearStart as Date | undefined,
    year
  );
  const [current, previous] = periods;
  const asOf = [
    DateTime.fromISO(previous.start).minus({ days: 1 }).toISODate(),
    previous.end,
    current.end,
  ];
  const stockTracked = !!fyo.singles.AccountingSettings?.enableInventory;

  const meta = await getAccountMeta(fyo);
  const { choices, loans } = await getAccountDetails(fyo, scale);
  const balances = await getBalances(fyo, asOf, scale);
  const classes = new Map(
    [...meta.values()].map((a) => [a.name, classify(a, choices, stockTracked)])
  );

  const rows = new Rows();
  const check = new Map<string, string>();
  const profit = zero();
  const tradeAccounts = new Map<string, Target>();
  const stockAccounts: string[] = [];
  let goodsElsewhere = false;

  for (const [name, balance] of balances) {
    const account = meta.get(name);
    if (!account || !balance.some((v) => v !== 0n)) {
      continue;
    }

    const { target, unsure } = classes.get(name)!;
    if (unsure && (balance[1] !== 0n || balance[2] !== 0n)) {
      check.set(name, t`Its line is a guess`);
    }

    if (['Income', 'Expense'].includes(account.rootType)) {
      const line = target as LineKey;
      if (
        account.accountType === 'Cost of Goods Sold' &&
        line !== 'purchases'
      ) {
        goodsElsewhere = true;
      }

      for (const d of [1, 2] as const) {
        rows.addBalance(line, name, d, balance[d] - balance[d - 1]);
      }
      DATES.forEach((d) => (profit[d] -= balance[d]));
      continue;
    }

    if (target === 'inventories' || target === 'unbilled') {
      stockAccounts.push(name);
    }

    if (
      target === 'tradeReceivables' ||
      target === 'tradePayables' ||
      target === 'unbilled'
    ) {
      tradeAccounts.set(name, target);
      continue;
    }

    for (const d of DATES) {
      let line = target as LineKey;
      if (target === 'tax') {
        line = balance[d] > 0n ? 'shortTermLoans' : 'otherCurrentLiabilities';
      } else if (target === 'bank') {
        line = balance[d] < 0n ? 'shortTermBorrowings' : 'cash';
      }
      if (line === 'longTermBorrowings' && d > 0 && balance[d] < 0n) {
        const due = getLoanDue(loans.get(name), asOf[d]);
        if (due === undefined) {
          const date = fyo.format(
            DateTime.fromISO(asOf[d]).plus({ years: 1 }).toJSDate(),
            'Date'
          );
          check.set(
            name,
            t`Enter on the account how much is due by ${date}, or choose Short-term borrowings if it is repayable on demand.`
          );
        }
        const soon = min(due ?? 0n, -balance[d]);
        rows.add(
          'shortTermBorrowings',
          t`${name} (due within 12 months)`,
          d,
          soon
        );
        rows.add(line, name, d, -balance[d] - soon);
        continue;
      }
      rows.addBalance(line, name, d, balance[d]);
    }
  }

  const ageing = await addTradeBalances(
    fyo,
    rows,
    check,
    tradeAccounts,
    meta,
    asOf,
    scale
  );

  for (const d of [1, 2] as const) {
    rows.add('reserves', t`Surplus: profit of earlier years`, d, profit[d - 1]);
    rows.add(
      'reserves',
      t`Surplus: profit for the year`,
      d,
      profit[d] - profit[d - 1]
    );
  }

  if (stockTracked && !goodsElsewhere) {
    await splitPurchases(fyo, rows, stockAccounts, periods, scale);
  }

  const lines = {} as Record<LineKey, Pair>;
  const breakup = {} as Record<LineKey, Row[]>;
  for (const { key } of LINES) {
    lines[key] = [rows.total(key, 2), rows.total(key, 1)];
    breakup[key] = [...(rows.lines.get(key) ?? [])]
      .map(([label, values]) => ({ label, amounts: toPair(values) }))
      .filter((r) => r.amounts.some((v) => v !== 0n));
  }

  return {
    scale,
    periods,
    lines,
    breakup,
    ...ageing,
    check: [...check].map(([account, reason]) => ({ account, reason })),
  };
}

type LoanDue = { yearEnd: string; next: bigint; before: bigint };

/** The line chosen for each account, and what the user typed about loans */
async function getAccountDetails(fyo: Fyo, scale: number) {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: [
      'name',
      'scheduleLine',
      'loanDueOn',
      'loanDueNext',
      'loanDueBefore',
    ],
  })) as Record<string, string | null>[];
  const choices = new Map<string, string>();
  const loans = new Map<string, LoanDue>();
  for (const row of rows) {
    choices.set(row.name!, row.scheduleLine ?? '');
    if (row.loanDueOn) {
      loans.set(row.name!, {
        yearEnd: localDay(row.loanDueOn),
        next: unitsFromDecimal(row.loanDueNext ?? '0', scale),
        before: unitsFromDecimal(row.loanDueBefore ?? '0', scale),
      });
    }
  }
  return { choices, loans };
}

/** Part of a loan due within a year of `yearEnd`; undefined if not known */
function getLoanDue(loan: LoanDue | undefined, yearEnd: string) {
  if (loan?.yearEnd === yearEnd) {
    return loan.next;
  }
  const earlier =
    loan &&
    DateTime.fromISO(loan.yearEnd)
      .plus({ days: 1 })
      .minus({ years: 1, days: 1 })
      .toISODate();
  return earlier === yearEnd ? loan!.before : undefined;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** Balance (debit minus credit) of each account on each of the three dates */
async function getBalances(
  fyo: Fyo,
  asOf: string[],
  scale: number
): Promise<Map<string, Triple>> {
  const starts = ['0001-01-01', ...asOf.map(dayAfter)];
  const ranges = await getNetBalances(
    fyo,
    DATES.map((d) => ({ fromDate: starts[d], toDate: starts[d + 1] }))
  );

  const result = new Map<string, Triple>();
  ranges.forEach((range, i) => {
    for (const [account, value] of range) {
      const balance = result.get(account) ?? zero();
      const units = unitsFromDecimal(value, scale);
      for (let d = i; d < 3; d++) {
        balance[d] += units;
      }
      result.set(account, balance);
    }
  });
  return result;
}

/**
 * Debtors and creditors, party by party: a party whose balance is the other
 * way round (an advance) goes to the other side of the Balance Sheet.
 */
async function addTradeBalances(
  fyo: Fyo,
  rows: Rows,
  check: Map<string, string>,
  accounts: Map<string, Target>,
  meta: Map<string, AccountMeta>,
  asOf: string[],
  scale: number
) {
  const pairs = (length: number) =>
    Array.from({ length }, (): Pair => [0n, 0n]);
  const receivableAgeing = pairs(RECEIVABLE_BUCKETS.length);
  const payableAgeing = {
    msme: { unbilled: pairs(1)[0], buckets: pairs(PAYABLE_BUCKETS.length) },
    others: { unbilled: pairs(1)[0], buckets: pairs(PAYABLE_BUCKETS.length) },
  };
  const laterReceivables: Pair = [0n, 0n];
  const laterPayables: Pair = [0n, 0n];
  const result = {
    receivableAgeing,
    payableAgeing,
    laterReceivables,
    laterPayables,
  };
  if (!accounts.size) {
    return result;
  }

  const entries = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: [
      'account',
      'party',
      'date',
      'debit',
      'credit',
      'referenceType',
      'referenceName',
    ],
    filters: {
      reverted: false,
      account: ['in', [...accounts.keys()]],
      date: ['<', dayAfter(asOf[2])],
    },
  })) as Entry[];

  const msme = await getMsmeSuppliers(fyo);
  const expected = await getOldDuesChoices(fyo);
  const undecided = new Map<string, bigint>();
  const bills = await getBills(fyo);
  const outstanding = await getBillsOutstanding(fyo, asOf, scale);

  const parties = new Map<string, Entry[]>();
  const hasParties = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.account}\u0000${entry.party ?? ''}`;
    const list = parties.get(key);
    if (list) {
      list.push(entry);
    } else {
      parties.set(key, [entry]);
    }
    if (entry.party) {
      hasParties.add(entry.account);
    }
  }

  for (const [key, list] of parties) {
    const [account, party] = key.split('\u0000');
    const target = accounts.get(account)!;
    const kind: Trade =
      target === 'tradeReceivables' ? 'receivable' : 'payable';
    const small = msme.has(party);
    const group = small ? 'msme' : 'others';
    const payableLine = small ? 'tradePayablesMsme' : 'tradePayablesOthers';
    // In an account kept by party, what has no party is nobody's advance.
    const unnamed = !party && hasParties.has(account);

    for (const d of DATES) {
      const before = dayAfter(asOf[d]);
      const upTo = list.filter((e) => localDay(e.date) < before);
      const balance = upTo.reduce(
        (sum, e) =>
          sum +
          unitsFromDecimal(e.debit, scale) -
          unitsFromDecimal(e.credit, scale),
        0n
      );
      if (balance === 0n) {
        continue;
      }

      if (unnamed && d > 0) {
        check.set(account, t`Has entries without a party`);
      }

      const owed = kind === 'receivable' ? balance : -balance;
      const opposite = owed < 0n && !unnamed;
      const column = d === 2 ? 0 : 1;

      if (target === 'unbilled') {
        if (balance > 0n) {
          rows.addBalance(
            'inventories',
            t`${account} (goods billed, not yet received)`,
            d,
            balance
          );
          continue;
        }

        rows.addBalance(payableLine, account, d, balance);
        if (d > 0) {
          payableAgeing[group].unbilled[column] -= balance;
        }
        continue;
      }

      if (opposite && kind === 'receivable') {
        rows.addBalance(
          'otherCurrentLiabilities',
          t`${account} (advances from customers)`,
          d,
          balance
        );
        continue;
      }

      if (opposite) {
        rows.addBalance(
          'shortTermLoans',
          t`${account} (advances to suppliers)`,
          d,
          balance
        );
        continue;
      }

      const line = kind === 'receivable' ? 'tradeReceivables' : payableLine;
      if (d === 0) {
        rows.addBalance(line, account, d, balance);
        continue;
      }

      const items = getAgeingItems(
        upTo,
        kind,
        bills[kind],
        outstanding[kind][d],
        scale
      );
      const buckets =
        kind === 'receivable' ? RECEIVABLE_BUCKETS : PAYABLE_BUCKETS;
      const totals =
        kind === 'receivable' ? receivableAgeing : payableAgeing[group].buckets;
      const amounts = ageBalance(owed, items, asOf[d], buckets);
      amounts.forEach((amount, i) => (totals[i][column] += amount));

      // Old dues stay current unless the user says that they are not
      // expected within 12 months: Schedule III goes by that, not by age.
      const old = amounts
        .filter((_, i) => buckets[i].months > 12)
        .reduce((sum, amount) => sum + amount, 0n);
      const choice = expected.get(party);
      const later = choice === 'After 12 Months' && old > 0n ? old : 0n;
      if (old > 0n && party && !choice && d === 2) {
        undecided.set(party, (undecided.get(party) ?? 0n) + old);
      }
      rows.add(line, account, d, owed - later);
      if (later) {
        const isReceivable = kind === 'receivable';
        rows.add(
          isReceivable ? 'otherNonCurrentAssets' : 'otherLongTermLiabilities',
          isReceivable
            ? t`${account} (expected after 12 months)`
            : t`${account} (to be paid after 12 months)`,
          d,
          later
        );
        (isReceivable ? laterReceivables : laterPayables)[column] += later;
      }
    }
  }

  for (const [party, amount] of undecided) {
    const money = fyo.format(
      fyo.pesa(unitsToDecimal(amount, scale)),
      'Currency'
    );
    check.set(
      party,
      t`${money} is overdue by more than a year. Open this customer or supplier and choose when the old dues will be settled.`
    );
  }

  return result;
}

const INVOICES: Record<Trade, string> = {
  receivable: ModelNameEnum.SalesInvoice,
  payable: ModelNameEnum.PurchaseInvoice,
};

/** Unpaid bills, and entries without a bill that added to what is owed */
function getAgeingItems(
  entries: Entry[],
  kind: Trade,
  bills: Map<string, Bill>,
  outstanding: Map<string, bigint>,
  scale: number
): AgeingItem[] {
  const items: AgeingItem[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = entry.referenceName ?? '';
    if (entry.referenceType === INVOICES[kind]) {
      const amount = outstanding.get(name) ?? 0n;
      if (!seen.has(name) && amount > 0n && bills.has(name)) {
        items.push({ due: bills.get(name)!.due, amount });
      }
      seen.add(name);
      continue;
    }

    const amount = unitsFromDecimal(
      kind === 'receivable' ? entry.debit : entry.credit,
      scale
    );
    if (amount > 0n) {
      items.push({ due: localDay(entry.date), amount });
    }
  }
  return items;
}

/** Micro and Small suppliers; traders are left out, as in MSME Dues */
async function getMsmeSuppliers(fyo: Fyo): Promise<Set<string>> {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'msmeTrader'],
    filters: { msmeType: ['in', ['Micro', 'Small']] },
  })) as { name: string; msmeTrader: number | null }[];
  return new Set(rows.filter((r) => !r.msmeTrader).map((r) => r.name));
}

/** Whether dues older than a year are expected soon, where the user said so */
async function getOldDuesChoices(fyo: Fyo): Promise<Map<string, string>> {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'oldDuesExpected'],
    filters: {
      oldDuesExpected: ['in', ['Within 12 Months', 'After 12 Months']],
    },
  })) as { name: string; oldDuesExpected: string }[];
  return new Map(rows.map((r) => [r.name, r.oldDuesExpected]));
}

/** When each bill fell due, else its bill date; returns have none */
async function getBills(fyo: Fyo): Promise<Record<Trade, Map<string, Bill>>> {
  const result = {
    receivable: new Map<string, Bill>(),
    payable: new Map<string, Bill>(),
  };
  for (const kind of ['receivable', 'payable'] as const) {
    const fields = ['name', 'date', 'dueDate', 'returnAgainst'];
    if (kind === 'payable') {
      fields.push('billDate');
    }

    const rows = (await fyo.db.getAll(INVOICES[kind], {
      fields,
      filters: { submitted: true },
    })) as {
      name: string;
      date: Date;
      dueDate?: Date;
      billDate?: Date;
      returnAgainst?: string;
    }[];
    for (const row of rows) {
      if (!row.returnAgainst) {
        const due = row.dueDate || row.billDate || row.date;
        result[kind].set(row.name, {
          due: DateTime.fromJSDate(due).toISODate(),
        });
      }
    }
  }
  return result;
}

async function getBillsOutstanding(fyo: Fyo, asOf: string[], scale: number) {
  const get = async (kind: Trade, date: string) => {
    const rows = await fyo.db.getOutstanding({
      invoiceType: INVOICES[kind] as ModelNameEnum.SalesInvoice,
      asOfDate: date,
      moneyScale: scale,
      byBill: true,
    });
    // With `byBill`, `party` holds the bill's name.
    return new Map(
      rows.map((r) => [r.party, unitsFromDecimal(r.total, scale)])
    );
  };
  const result = {
    receivable: [] as Map<string, bigint>[],
    payable: [] as Map<string, bigint>[],
  };
  for (const kind of ['receivable', 'payable'] as const) {
    for (const d of [1, 2] as const) {
      result[kind][d] = await get(kind, asOf[d]);
    }
  }
  return result;
}

/**
 * With stock tracking, a purchase is debited to stock and its cost reaches
 * Cost of Goods Sold only when the goods are sold. So purchases are that cost
 * plus closing stock less opening stock, and the change in inventories is
 * opening less closing: together they are the cost in the ledger.
 */
async function splitPurchases(
  fyo: Fyo,
  rows: Rows,
  stockAccounts: string[],
  periods: [Period, Period],
  scale: number
) {
  const [current, previous] = periods;
  const opening = await getOpeningStock(fyo, stockAccounts, scale);
  for (const [d, period] of [
    [1, previous],
    [2, current],
  ] as const) {
    const brought = opening
      .filter((e) => e.date >= period.start && e.date < dayAfter(period.end))
      .reduce((sum, e) => sum + e.amount, 0n);
    const open = rows.total('inventories', d - 1) + brought;
    const close = rows.total('inventories', d);
    rows.add('purchases', t`Add: closing stock`, d, close);
    rows.add('purchases', t`Less: opening stock`, d, -open);
    rows.add('inventoryChanges', t`Opening stock`, d, open);
    rows.add('inventoryChanges', t`Less: closing stock`, d, -close);
  }
}

/** Stock brought in by an Opening Entry is opening stock, not a purchase */
async function getOpeningStock(fyo: Fyo, accounts: string[], scale: number) {
  if (!accounts.length) {
    return [];
  }

  const journals = (await fyo.db.getAllRaw(ModelNameEnum.JournalEntry, {
    fields: ['name'],
    filters: {
      entryType: 'Opening Entry',
      submitted: true,
      cancelled: false,
    },
  })) as { name: string }[];
  if (!journals.length) {
    return [];
  }

  const entries = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['date', 'debit', 'credit'],
    filters: {
      reverted: false,
      account: ['in', accounts],
      referenceType: ModelNameEnum.JournalEntry,
      referenceName: ['in', journals.map((j) => j.name)],
    },
  })) as { date: string; debit: string; credit: string }[];
  return entries.map((e) => ({
    date: localDay(e.date),
    amount:
      unitsFromDecimal(e.debit, scale) - unitsFromDecimal(e.credit, scale),
  }));
}

export function sumSections(data: ScheduleData, ...sections: Section[]): Pair {
  return sumLines(
    data,
    LINES.filter((l) => sections.includes(l.section)).map((l) => l.key)
  );
}

export function sumLines(data: ScheduleData, keys: LineKey[]): Pair {
  return keys.reduce<Pair>(
    (sum, key) => [sum[0] + data.lines[key][0], sum[1] + data.lines[key][1]],
    [0n, 0n]
  );
}

const subtract = (a: Pair, b: Pair): Pair => [a[0] - b[0], a[1] - b[1]];
const add = (a: Pair, b: Pair): Pair => [a[0] + b[0], a[1] + b[1]];

export function getProfitTotals(data: ScheduleData) {
  const totalIncome = sumSections(data, 'income');
  const totalExpenses = sumSections(data, 'expenses');
  const beforeExceptional = subtract(totalIncome, totalExpenses);
  const beforeExtraordinary = subtract(
    beforeExceptional,
    data.lines.exceptionalItems
  );
  const beforeTax = subtract(
    beforeExtraordinary,
    data.lines.extraordinaryItems
  );
  const continuing = subtract(beforeTax, sumSections(data, 'tax'));
  const discontinuing = subtract(
    data.lines.discontinuingProfit,
    data.lines.discontinuingTax
  );
  return {
    totalIncome,
    totalExpenses,
    beforeExceptional,
    beforeExtraordinary,
    beforeTax,
    continuing,
    discontinuing,
    profit: add(continuing, discontinuing),
  };
}
