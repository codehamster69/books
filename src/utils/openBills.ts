import { t } from 'fyo';
import { DateTime } from 'luxon';
import { Money } from 'pesa';
import { fyo } from 'src/initFyo';

export interface OpenBill {
  name: string;
  party: string;
  amount: Money;
  /** Whole days past the due date, 0 when not late */
  daysLate: number;
}

/** Submitted bills with money still to come in or go out, most late first. */
export async function getOpenBills(
  schemaName: 'SalesInvoice' | 'PurchaseInvoice'
): Promise<OpenBill[]> {
  const rows = await fyo.db.getAllRaw(schemaName, {
    fields: ['name', 'party', 'date', 'dueDate', 'outstandingAmount'],
    filters: { submitted: true, cancelled: false },
    orderBy: 'date',
    order: 'asc',
  });

  const today = DateTime.local().startOf('day');
  return rows
    .map((row) => ({
      name: row.name as string,
      party: (row.party as string) ?? '',
      amount: fyo.pesa((row.outstandingAmount as string) ?? 0),
      daysLate: getDaysLate(row.dueDate as string | null, today),
    }))
    .filter(({ amount }) => amount.isPositive())
    .sort((a, b) => b.daysLate - a.daysLate);
}

function getDaysLate(dueDate: string | null, today: DateTime): number {
  if (!dueDate) {
    return 0;
  }

  const due = DateTime.fromISO(dueDate).startOf('day');
  return Math.max(0, Math.floor(today.diff(due, 'days').days));
}

/** Money lying in cash and bank accounts right now. */
export async function getMoneyInHand(): Promise<number> {
  const accounts = await fyo.db.getAllRaw('Account', {
    filters: { accountType: ['in', ['Cash', 'Bank']], isGroup: false },
  });
  const names = new Set(accounts.map(({ name }) => name as string));
  const totals = await fyo.db.getTotalCreditAndDebit();
  return totals
    .filter(({ account }) => names.has(account))
    .reduce((sum, { totalDebit, totalCredit }) => {
      return sum + totalDebit - totalCredit;
    }, 0);
}

export function getLateText(daysLate: number): string {
  return daysLate === 1 ? t`1 day late` : t`${daysLate} days late`;
}
