/**
 * Ageing of trade receivables and trade payables (Schedule III, Division I,
 * as amended in 2021): periods run from the due date of payment, or from the
 * date of the transaction where there is none.
 */
import { t } from 'fyo';
import { DateTime } from 'luxon';

/** A bill, or a journal entry and the like, that added to what is owed */
export type AgeingItem = { due: string; amount: bigint };

export type Bucket = { key: string; label: string; months: number };

const last = Infinity;

export const RECEIVABLE_BUCKETS: Bucket[] = [
  { key: 'notDue', label: t`Not due`, months: 0 },
  { key: 'upTo6Months', label: t`Less than 6 months`, months: 6 },
  { key: 'upTo1Year', label: t`6 months - 1 year`, months: 12 },
  { key: 'upTo2Years', label: t`1-2 years`, months: 24 },
  { key: 'upTo3Years', label: t`2-3 years`, months: 36 },
  { key: 'over3Years', label: t`More than 3 years`, months: last },
];

export const PAYABLE_BUCKETS: Bucket[] = [
  { key: 'notDue', label: t`Not due`, months: 0 },
  { key: 'upTo1Year', label: t`Less than 1 year`, months: 12 },
  { key: 'upTo2Years', label: t`1-2 years`, months: 24 },
  { key: 'upTo3Years', label: t`2-3 years`, months: 36 },
  { key: 'over3Years', label: t`More than 3 years`, months: last },
];

/** Index into `buckets`; a bill due on the date itself is not yet due */
export function getBucket(
  due: string,
  asOfDate: string,
  buckets: Bucket[]
): number {
  if (due >= asOfDate) {
    return 0;
  }

  const from = DateTime.fromISO(due);
  return buckets.findIndex(
    ({ months }, i) =>
      i > 0 && (months === last || asOfDate < from.plus({ months }).toISODate())
  );
}

/**
 * Spreads a party's balance over its bills. Money received or paid that is
 * not set against a bill settles the oldest first.
 */
export function ageBalance(
  balance: bigint,
  items: AgeingItem[],
  asOfDate: string,
  buckets: Bucket[]
): bigint[] {
  const amounts = buckets.map(() => 0n);
  let settled = items.reduce((sum, i) => sum + i.amount, 0n) - balance;
  for (const item of [...items].sort((a, b) => a.due.localeCompare(b.due))) {
    const used = settled > 0n ? min(settled, item.amount) : 0n;
    settled -= used;
    amounts[getBucket(item.due, asOfDate, buckets)] += item.amount - used;
  }

  // What the bills and entries don't explain counts as new, so that the
  // periods always add up to the balance.
  amounts[1] -= settled;

  return amounts;
}

function min(a: bigint, b: bigint) {
  return a < b ? a : b;
}
