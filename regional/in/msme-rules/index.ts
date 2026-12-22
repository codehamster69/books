/**
 * MSMED Act payment limits and interest rates as data, so that they can be
 * corrected without touching code. Each rate is three times the RBI Bank Rate
 * (s.16), in percent a year, from the day it came into force.
 */
import { DateTime } from 'luxon';
import rules from './rules.json';

/** s.15: the agreed days, at most 45; 15 with no written agreement. */
export function getMsmePaymentDays(agreedDays?: number | null): number {
  return agreedDays && agreedDays > 0
    ? Math.min(agreedDays, rules.maxAgreedPaymentDays)
    : rules.paymentDaysWithoutAgreement;
}

/**
 * The rate on a day (`YYYY-MM-DD`). Days before the first entry take the
 * first rate: older rates are not in the data.
 */
export function getMsmeInterestRate(day: string): number {
  const rates = rules.interestRates;
  let { rate } = rates[0];
  for (const entry of rates) {
    if (entry.effectiveFrom <= day) {
      rate = entry.rate;
    }
  }
  return rate;
}

/**
 * The days after `dueBy` up to and including `asOfDate` on which interest
 * runs, with the month end (counted from `dueBy`) flagged for compounding.
 */
export function* getInterestDays(dueBy: string, asOfDate: string) {
  const start = DateTime.fromISO(dueBy);
  let months = 1;
  let monthEnd = start.plus({ months }).toISODate();
  for (let days = 1; ; days++) {
    const day = start.plus({ days }).toISODate();
    if (day > asOfDate) {
      return;
    }
    const isMonthEnd = day === monthEnd;
    yield { day, isMonthEnd };
    if (isMonthEnd) {
      monthEnd = start.plus({ months: ++months }).toISODate();
    }
  }
}
