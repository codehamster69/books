/**
 * Finding bank statements in the Downloads folder, so a user who downloads
 * a statement from net banking can import it without hunting for the file.
 *
 * Banks' statements overlap (a "last 30 days" download repeats last week's
 * lines), so only lines not already in a saved statement of the same bank
 * account are imported. Lines are compared as a multiset on date, amount and
 * reference (or description when there is no reference): two genuine,
 * identical bank charges on one day stay two lines, as long as the file has
 * more of them than the books do.
 */
import {
  DEFAULT_MONEY_SCALE as scale,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';
import { normalizeReference } from './matchStatement';
import type { ParsedStatement } from './parseStatement';

export interface DownloadedFile {
  path: string;
  name: string;
  size: number;
  /** Last modified, in ms since the epoch */
  modified: number;
}

export interface SavedLine {
  /** `YYYY-MM-DD` */
  date: string;
  /** Signed decimal, money in is positive */
  amount: string | number;
  reference?: string;
  description?: string;
}

export const statementExtensions = ['csv', 'xlsx'];
/** Files older than this are not offered. */
export const downloadsMaxAgeDays = 45;
/** Bigger files are not statements, or not ones worth reading unasked. */
export const downloadsMaxBytes = 20 * 1024 * 1024;

export function isStatementFile(file: DownloadedFile, now = Date.now()) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return (
    statementExtensions.includes(extension) &&
    !file.name.startsWith('~$') &&
    file.size > 0 &&
    file.size <= downloadsMaxBytes &&
    now - file.modified <= downloadsMaxAgeDays * 86_400_000
  );
}

function amountKey(amount: string | number) {
  try {
    return String(unitsFromDecimal(amount, scale));
  } catch {
    return String(amount).trim();
  }
}

function lineKey(line: SavedLine) {
  const reference =
    normalizeReference(line.reference) ||
    (line.description ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  return `${line.date.slice(0, 10)}|${amountKey(line.amount)}|${reference}`;
}

/** Lines of a downloaded statement that the books don't hold yet. */
export function getNewLines<T extends SavedLine>(
  lines: T[],
  saved: SavedLine[]
): T[] {
  const counts = new Map<string, number>();
  for (const line of saved) {
    const key = lineKey(line);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return lines.filter((line) => {
    const key = lineKey(line);
    const left = counts.get(key) ?? 0;
    if (left > 0) {
      counts.set(key, left - 1);
      return false;
    }
    return true;
  });
}

/**
 * The statement cut down to its new lines. Opening and closing balances are
 * taken from the bank's running balance where it prints one.
 */
export function keepNewLines(
  parsed: ParsedStatement,
  saved: SavedLine[]
): ParsedStatement {
  const lines = getNewLines(parsed.lines, saved);
  if (lines.length === parsed.lines.length) {
    return parsed;
  }
  const dates = lines.map((line) => line.date).sort();
  // parseStatement puts lines in date order.
  const first = lines[0];
  const last = lines[lines.length - 1];
  return {
    ...parsed,
    lines,
    fromDate: dates[0],
    toDate: dates[dates.length - 1],
    openingBalance:
      first?.balance !== undefined
        ? unitsToDecimal(
            unitsFromDecimal(first.balance, scale) -
              unitsFromDecimal(first.amount, scale),
            scale
          )
        : undefined,
    closingBalance: last?.balance,
  };
}
