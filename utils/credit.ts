/**
 * Credit control helpers: due dates from a party's credit days, days a bill
 * is overdue, and simple interest on overdue amounts (as Tally's interest
 * calculation does by default: amount x rate x days / 365).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function toUtcDay(value: Date | string): number {
  const d = typeof value === 'string' ? new Date(value) : value;
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Bill date plus credit days, as a local date at midnight. */
export function getDueDate(billDate: Date | string, creditDays: number): Date {
  const d = typeof billDate === 'string' ? new Date(billDate) : billDate;
  const due = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  due.setDate(due.getDate() + Math.max(0, Math.floor(creditDays || 0)));
  return due;
}

/** Whole days from the due date to the as-of date; 0 if not yet due. */
export function getDaysOverdue(
  dueDate: Date | string,
  asOfDate: Date | string
): number {
  const days = Math.round((toUtcDay(asOfDate) - toUtcDay(dueDate)) / DAY_MS);
  return Math.max(0, days);
}

/** Simple interest for the overdue period, unrounded. */
export function getOverdueInterest(
  outstanding: number,
  ratePerYear: number,
  daysOverdue: number
): number {
  if (outstanding <= 0 || ratePerYear <= 0 || daysOverdue <= 0) {
    return 0;
  }

  return (outstanding * ratePerYear * daysOverdue) / (100 * 365);
}

/**
 * Credit limit check. Returns the amount by which the limit would be
 * exceeded, or 0 when within the limit or no limit is set.
 */
export function getCreditLimitExcess(
  creditLimit: number,
  currentOutstanding: number,
  billAmount: number
): number {
  if (!creditLimit || creditLimit <= 0) {
    return 0;
  }

  const excess = currentOutstanding + billAmount - creditLimit;
  return excess > 0.005 ? excess : 0;
}
