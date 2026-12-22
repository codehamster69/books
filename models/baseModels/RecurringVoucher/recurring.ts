import { Fyo } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { isLanPath } from 'utils/lanPath';

export type Frequency =
  | 'Weekly'
  | 'Monthly'
  | 'Quarterly'
  | 'Half-yearly'
  | 'Yearly';

export type RecurringType = 'SalesInvoice' | 'PurchaseInvoice' | 'JournalEntry';

const monthsPerPeriod: Record<Exclude<Frequency, 'Weekly'>, number> = {
  Monthly: 1,
  Quarterly: 3,
  'Half-yearly': 6,
  Yearly: 12,
};

/**
 * The date of the nth occurrence (0 is the start date). Always counted from
 * the start date, so a schedule on the 31st goes to the last day of a short
 * month and back to the 31st after it.
 */
export function getOccurrence(
  startDate: string,
  frequency: Frequency,
  n: number
): string {
  const start = DateTime.fromISO(startDate);
  const date =
    frequency === 'Weekly'
      ? start.plus({ weeks: n })
      : start.plus({ months: n * monthsPerPeriod[frequency] });
  return date.toISODate();
}

/** The number of the first occurrence on or after `from`. */
function getIndexFrom(startDate: string, frequency: Frequency, from: string) {
  let n = 0;
  while (getOccurrence(startDate, frequency, n) < from) {
    n += 1;
  }
  return n;
}

export function getFirstOccurrence(
  startDate: string,
  frequency: Frequency,
  from: string
): string {
  return getOccurrence(
    startDate,
    frequency,
    getIndexFrom(startDate, frequency, from)
  );
}

export interface RecurringResult {
  made: { schemaName: RecurringType; name: string; recurring: string }[];
  failed: { recurring: string; date: string; message: string }[];
}

interface Schedule {
  name: string;
  voucherType: RecurringType;
  sourceName: string;
  frequency: Frequency;
  startDate: string;
  endDate: string | null;
  nextDate: string | null;
  submitAutomatically: number | boolean;
}

const running = new WeakMap<Fyo, Promise<RecurringResult>>();

/**
 * Makes every voucher that has fallen due up to `today`, each dated on its
 * own date. Safe to run again: a date that already has a voucher from the
 * same schedule is not made twice. A computer that opened the company over
 * the LAN does nothing, the host does it.
 */
export function runRecurringVouchers(
  fyo: Fyo,
  today = DateTime.local().toISODate()
): Promise<RecurringResult> {
  let run = running.get(fyo);
  if (!run) {
    run = makeDueVouchers(fyo, today).finally(() => running.delete(fyo));
    running.set(fyo, run);
  }
  return run;
}

async function makeDueVouchers(
  fyo: Fyo,
  today: string
): Promise<RecurringResult> {
  const result: RecurringResult = { made: [], failed: [] };
  const dbPath = fyo.db.dbPath;
  if (isLanPath(dbPath)) {
    return result;
  }

  const schedules = (await fyo.db.getAllRaw(ModelNameEnum.RecurringVoucher, {
    fields: [
      'name',
      'voucherType',
      'sourceName',
      'frequency',
      'startDate',
      'endDate',
      'nextDate',
      'submitAutomatically',
    ],
    filters: { enabled: true },
    orderBy: 'name',
    order: 'asc',
  })) as unknown as Schedule[];

  for (const schedule of schedules) {
    const { startDate, endDate, frequency } = schedule;
    let n = getIndexFrom(
      startDate,
      frequency,
      schedule.nextDate ?? schedule.startDate
    );
    let date = getOccurrence(startDate, frequency, n);

    try {
      while (date <= today && (!endDate || date <= endDate)) {
        // Another company was opened while this was running.
        if (fyo.db.dbPath !== dbPath) {
          return result;
        }

        await makeVoucher(fyo, schedule, date, result);
        n += 1;
        date = getOccurrence(startDate, frequency, n);

        const doc = await fyo.doc.getDoc(
          ModelNameEnum.RecurringVoucher,
          schedule.name
        );
        await doc.load();
        await doc.setAndSync('nextDate', DateTime.fromISO(date).toJSDate());
      }
    } catch (error) {
      result.failed.push({
        recurring: schedule.name,
        date,
        message: (error as Error).message,
      });
    }
  }

  return result;
}

async function makeVoucher(
  fyo: Fyo,
  schedule: Schedule,
  date: string,
  result: RecurringResult
) {
  const { voucherType, sourceName, name: recurring } = schedule;
  const source = await fyo.doc.getDoc(voucherType, sourceName);
  if (source.cancelled) {
    throw new Error(fyo.t`${sourceName} is cancelled.`);
  }

  // The voucher being copied already covers its own date.
  if (DateTime.fromJSDate(source.date as Date).toISODate() === date) {
    return;
  }

  const [existing] = (await fyo.db.getAllRaw(voucherType, {
    fields: ['name', 'submitted', 'cancelled'],
    filters: { recurringVoucher: recurring, recurringDate: date },
  })) as { name: string; submitted: number; cancelled: number }[];

  let doc: Doc;
  if (existing) {
    // Saved earlier but not submitted, for example if the app was closed.
    if (
      !schedule.submitAutomatically ||
      existing.submitted ||
      existing.cancelled
    ) {
      return;
    }
    doc = await fyo.doc.getDoc(voucherType, existing.name);
  } else {
    doc = await copyVoucher(source, recurring, date);
    await doc.sync();
    result.made.push({ schemaName: voucherType, name: doc.name!, recurring });
  }

  if (!schedule.submitAutomatically) {
    return;
  }

  try {
    await doc.submit();
  } catch (error) {
    // The draft stays for the user to fix, later dates are still made.
    await doc.load();
    result.failed.push({
      recurring,
      date,
      message: fyo.t`${doc.name!} was saved as a draft: ${
        (error as Error).message
      }`,
    });
  }
}

/** A draft copy of `source` for `date`, made the way Duplicate does it. */
async function copyVoucher(source: Doc, recurring: string, date: string) {
  const doc = source.duplicate();
  const isInvoice = source.schemaName !== ModelNameEnum.JournalEntry;

  if (isInvoice) {
    // What happened to the source bill does not carry over to the new one.
    Object.assign(doc, {
      backReference: null,
      order: null,
      quote: null,
      billNo: null,
      billDate: null,
      isReturned: false,
      isFullyReturned: false,
      isPOS: false,
      redeemLoyaltyPoints: false,
      loyaltyPoints: 0,
      coupons: [],
      settledAmount: source.fyo.pesa(0),
    });
    for (const row of (doc.items ?? []) as Doc[]) {
      row.stockNotTransferred = null;
      row.orderItem = null;
    }
  }

  doc.recurringVoucher = recurring;
  // Noon, so that the date is the same day in any time zone conversion.
  await doc.set('date', DateTime.fromISO(date).set({ hour: 12 }).toJSDate());
  doc.recurringDate = DateTime.fromISO(date).toJSDate();
  return doc;
}
