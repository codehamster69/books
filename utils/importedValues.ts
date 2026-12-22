import { DateTime } from 'luxon';
import { FieldType, RawValue } from 'schemas/types';

/**
 * Text people type in spreadsheets: 23/12/2026, ₹ 1,250.50, Yes. Returns the
 * plain form the converter reads, or null if the text can't be understood.
 */

// Days come first, as they are written in India.
const DATE_FORMATS = [
  'd/M/yyyy',
  'd/M/yy',
  'd MMM yyyy',
  'd MMM yy',
  'd MMMM yyyy',
];
const TIMES = ['', ' H:mm', ' H:mm:ss', ' h:mm a', ' h:mm:ss a'];
const YES = ['yes', 'y', 'true', '1'];
const NO = ['no', 'n', 'false', '0'];

export function normaliseImported(
  value: RawValue,
  fieldtype: FieldType
): RawValue {
  if (typeof value !== 'string') {
    return value;
  }

  const text = value.trim();
  if (fieldtype === 'Date' || fieldtype === 'Datetime') {
    return parseDate(text);
  }

  if (fieldtype === 'Check') {
    const word = text.toLowerCase();
    if (YES.includes(word)) return '1';
    if (NO.includes(word)) return '0';
    return null;
  }

  if (['Currency', 'Float', 'Int'].includes(fieldtype)) {
    const number = text
      .replace(/^(-?)\s*(₹|rs\.?|inr)\s*/i, '$1')
      .replace(/[,\s\u00a0]/g, '');
    if (number === '') return '0';
    return Number.isFinite(Number(number)) ? number : null;
  }

  return value;
}

function parseDate(text: string): string | null {
  // An ISO date, also with a space before the time as spreadsheets show it
  const iso = text.replace(/^(\d{4}-\d{2}-\d{2})\s+(?=\d)/, '$1T');
  if (DateTime.fromISO(iso).isValid && /^\d{4}-/.test(iso)) {
    return iso;
  }

  const spaced = text
    .replace(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})/, '$1/$2/$3')
    .replace(/^(\d{1,2})[-./ ]([a-z]+)[-./, ]+(\d{2,4})/i, '$1 $2 $3')
    .replace(/\s+/g, ' ');
  for (const format of DATE_FORMATS) {
    for (const time of TIMES) {
      const date = DateTime.fromFormat(spaced, format + time, {
        locale: 'en',
      });
      if (date.isValid) {
        return time ? date.toISO({ includeOffset: false }) : date.toISODate();
      }
    }
  }
  return null;
}
