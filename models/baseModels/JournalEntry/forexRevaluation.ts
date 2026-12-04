/**
 * Revaluation of bills in foreign currency that are still open at a date.
 *
 * A bill's outstanding amount is kept in the company currency at the bill's
 * own exchange rate. At a period end the foreign amount still due is worth
 * more or less at that day's rate; the difference is an unrealised exchange
 * gain or loss. It is posted as a journal entry on the date and reversed by
 * a second entry the next day, so the bills settle at their own rates as
 * before (the Tally and ERPNext practice).
 */
import type { Fyo } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';

export const DEFAULT_EXCHANGE_ACCOUNT = 'Exchange Gain/Loss';

export interface RevaluationLine {
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice;
  name: string;
  party: string;
  account: string;
  currency: string;
  /** Rate the bill was booked at */
  bookedRate: number;
  /** Foreign currency still due */
  foreignOutstanding: number;
  /** Company currency, at the booked rate */
  bookedOutstanding: number;
  /** Company currency, at the new rate */
  revalued: number;
  /** Gain when positive, loss when negative */
  gain: number;
}

const round = (value: number) => Math.round(value * 100) / 100 || 0;
const day = (value: unknown) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value ?? '').slice(0, 10);

/** Foreign currencies with bills open on or before the date. */
export async function getOpenForeignBills(fyo: Fyo, date: string) {
  const base = fyo.singles.SystemSettings?.currency;
  const rows: {
    schemaName: RevaluationLine['schemaName'];
    name: string;
    party: string;
    account: string;
    currency: string;
    exchangeRate: number;
    outstanding: number;
  }[] = [];
  for (const schemaName of [
    ModelNameEnum.SalesInvoice,
    ModelNameEnum.PurchaseInvoice,
  ] as const) {
    const raw = await fyo.db.getAllRaw(schemaName, {
      fields: [
        'name',
        'party',
        'account',
        'currency',
        'exchangeRate',
        'outstandingAmount',
        'date',
      ],
      filters: { submitted: true, cancelled: false },
      orderBy: 'date',
      order: 'asc',
    });
    for (const row of raw) {
      const outstanding = fyo.pesa((row.outstandingAmount as string) || 0);
      const currency = String(row.currency ?? '');
      if (
        !currency ||
        currency === base ||
        outstanding.isZero() ||
        day(row.date) > date
      ) {
        continue;
      }
      rows.push({
        schemaName,
        name: String(row.name),
        party: String(row.party),
        account: String(row.account),
        currency,
        exchangeRate: Number(row.exchangeRate) || 1,
        outstanding: outstanding.float,
      });
    }
  }
  return rows;
}

/**
 * Each open bill revalued at the new rates. A sale gains when the rate
 * rises (the buyer owes more in company currency); a purchase loses.
 */
export async function getRevaluation(
  fyo: Fyo,
  date: string,
  rates: Record<string, number>
): Promise<RevaluationLine[]> {
  const bills = await getOpenForeignBills(fyo, date);
  const lines: RevaluationLine[] = [];
  for (const bill of bills) {
    const rate = rates[bill.currency];
    if (!rate || rate <= 0) {
      continue;
    }
    const foreign = round(bill.outstanding / bill.exchangeRate);
    const revalued = round(foreign * rate);
    const difference = round(revalued - bill.outstanding);
    lines.push({
      schemaName: bill.schemaName,
      name: bill.name,
      party: bill.party,
      account: bill.account,
      currency: bill.currency,
      bookedRate: bill.exchangeRate,
      foreignOutstanding: foreign,
      bookedOutstanding: round(bill.outstanding),
      revalued,
      gain:
        bill.schemaName === ModelNameEnum.SalesInvoice
          ? difference
          : -difference,
    });
  }
  return lines;
}

/**
 * Posts the revaluation on the date and its reversal on the next day.
 * Returns the names of the two journal entries.
 */
export async function postRevaluation(
  fyo: Fyo,
  date: string,
  lines: RevaluationLine[],
  exchangeAccount = DEFAULT_EXCHANGE_ACCOUNT
): Promise<string[]> {
  if (!(await fyo.db.exists(ModelNameEnum.Account, exchangeAccount))) {
    throw new ValidationError(
      `Account ${exchangeAccount} does not exist. Choose the exchange gain or loss account.`
    );
  }

  // Net per receivable/payable account; positive means debit.
  const byAccount = new Map<string, number>();
  let gain = 0;
  for (const line of lines) {
    // A gain raises a receivable (debit) or lowers a payable (debit too).
    const debit = line.gain;
    byAccount.set(
      line.account,
      round((byAccount.get(line.account) ?? 0) + debit)
    );
    gain = round(gain + line.gain);
  }
  if (!gain && [...byAccount.values()].every((value) => !value)) {
    throw new ValidationError('Nothing to revalue at these rates.');
  }

  const accounts = (reverse: boolean) => {
    const rows: { account: string; debit: number; credit: number }[] = [];
    const push = (account: string, amount: number) => {
      const signed = reverse ? -amount : amount;
      if (signed) {
        rows.push({
          account,
          debit: Math.max(signed, 0),
          credit: Math.max(-signed, 0),
        });
      }
    };
    for (const [account, amount] of byAccount) {
      push(account, amount);
    }
    push(exchangeAccount, -gain);
    return rows.map((row) => ({
      account: row.account,
      debit: fyo.pesa(row.debit),
      credit: fyo.pesa(row.credit),
    }));
  };

  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDay = next.toISOString().slice(0, 10);
  const bills = lines.map((line) => line.name).join(', ');
  const names: string[] = [];
  for (const [entryDate, reverse, remark] of [
    [date, false, `Forex revaluation of ${bills} at ${date} rates`],
    [nextDay, true, `Reversal of the forex revaluation of ${date}`],
  ] as const) {
    const entry = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
      entryType: 'Journal Entry',
      date: entryDate,
      userRemark: remark.slice(0, 500),
      accounts: accounts(reverse),
    });
    await entry.sync();
    await entry.submit();
    names.push(entry.name!);
  }
  return names;
}
