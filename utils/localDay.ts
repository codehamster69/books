import { DateTime } from 'luxon';

/**
 * Datetime columns hold UTC time, so in India a voucher dated 1 April is
 * stored as 2026-03-31T18:30:00.000Z. Reading its day off the stored text, or
 * comparing that text with '2026-04-01', puts it in March. Use these for
 * anything that asks "which day" or "up to which day".
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isDateOnly(value: unknown): value is string {
  return typeof value === 'string' && DATE_ONLY.test(value);
}

/** The calendar day (`YYYY-MM-DD`) of a stored or loaded date, '' if none. */
export function localDay(value: unknown): string {
  if (value instanceof Date) {
    return Number.isNaN(value.valueOf())
      ? ''
      : DateTime.fromJSDate(value).toISODate();
  }

  const text = String(value ?? '').trim();
  if (text.length <= 10) {
    return text;
  }
  const date = DateTime.fromISO(text);
  return date.isValid ? date.toISODate() : text.slice(0, 10);
}

/** The day after a `YYYY-MM-DD` day. */
export function dayAfter(day: string): string {
  return DateTime.fromISO(day).plus({ days: 1 }).toISODate();
}

/**
 * Where a `YYYY-MM-DD` day begins in a Datetime column. Values that already
 * have a time are returned as they are. In UTC the day itself is returned,
 * so that rows stored without a time still count as that day.
 */
export function dayStart(value: string): string {
  if (!isDateOnly(value)) {
    return value;
  }
  const start = DateTime.fromISO(value);
  return !start.isValid || start.offset === 0
    ? value
    : start.toUTC().toISO() ?? value;
}

/** SQL for the calendar day of a Datetime column. */
export function sqlLocalDay(column: string): string {
  return `(case when length(${column}) = 10 then ${column} else date(${column}, 'localtime') end)`;
}
