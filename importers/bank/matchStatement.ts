/**
 * Suggests which voucher in the books each bank statement line is.
 *
 * A pair is only considered when the amounts are exactly equal (same sign,
 * compared as bigint units) and the dates are close. Among those, a matching
 * cheque/UTR reference counts most, then date closeness, then the party name
 * appearing in the bank's narration. Pairs are assigned best first, so every
 * line and every voucher is used at most once.
 */
import { DEFAULT_MONEY_SCALE, unitsFromDecimal } from 'utils/exactMoney';
import type { StatementLine } from './parseStatement';

export interface BookEntry {
  referenceType: string;
  referenceName: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** Signed decimal: a debit to the bank account (money in) is positive. */
  amount: string;
  reference?: string;
  party?: string;
}

export interface StatementMatch {
  /** Index into the statement lines passed in. */
  line: number;
  referenceType: string;
  referenceName: string;
  score: number;
  reason: 'reference' | 'amount and date';
}

export interface MatchOptions {
  /** Days a cheque may take to clear after it is entered in the books. */
  daysAfter?: number;
  /** Days a bank may show a transaction before it is entered in the books. */
  daysBefore?: number;
}

const DAY = 86_400_000;

function days(from: string, to: string) {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY);
}

/**
 * Keeps the letters and digits of a reference and drops leading zeros, so
 * cheque "000123" equals "123". References shorter than 3 characters are
 * too ambiguous and give "".
 */
export function normalizeReference(text: string | undefined) {
  const value = (text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return value.length >= 3 ? value.replace(/^0+/, '') : '';
}

function referenceScore(line: StatementLine, entry: BookEntry) {
  const reference = normalizeReference(entry.reference);
  if (!reference) {
    return 0;
  }
  if (normalizeReference(line.reference) === reference) {
    return 100;
  }
  // A UTR or cheque number inside the narration. Short numbers would match
  // by chance, so this needs at least 6 characters.
  const narration = `${line.reference} ${line.description}`
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return reference.length >= 6 && narration.includes(reference) ? 80 : 0;
}

function partyScore(line: StatementLine, entry: BookEntry) {
  const words = (entry.party ?? '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((word) => word.length >= 4);
  const narration = line.description.toUpperCase();
  return words.some((word) => narration.includes(word)) ? 10 : 0;
}

export function matchStatement(
  lines: StatementLine[],
  entries: BookEntry[],
  { daysAfter = 15, daysBefore = 3 }: MatchOptions = {}
): StatementMatch[] {
  const byAmount = new Map<bigint, number[]>();
  entries.forEach((entry, index) => {
    const units = unitsFromDecimal(entry.amount, DEFAULT_MONEY_SCALE);
    byAmount.set(units, [...(byAmount.get(units) ?? []), index]);
  });

  const pairs: { line: number; entry: number; score: number; ref: number }[] =
    [];
  lines.forEach((line, lineIndex) => {
    const units = unitsFromDecimal(line.amount, DEFAULT_MONEY_SCALE);
    for (const entryIndex of byAmount.get(units) ?? []) {
      const entry = entries[entryIndex];
      // Positive when the bank shows it after the books do.
      const lag = days(entry.date, line.date);
      if (lag > daysAfter || lag < -daysBefore) {
        continue;
      }
      const ref = referenceScore(line, entry);
      const score =
        ref + (30 - Math.min(Math.abs(lag), 30)) + partyScore(line, entry);
      pairs.push({ line: lineIndex, entry: entryIndex, score, ref });
    }
  });

  pairs.sort(
    (a, b) =>
      b.score - a.score ||
      a.line - b.line ||
      entries[a.entry].referenceName.localeCompare(
        entries[b.entry].referenceName
      )
  );

  const usedLines = new Set<number>();
  const usedEntries = new Set<number>();
  const matches: StatementMatch[] = [];
  for (const { line, entry, score, ref } of pairs) {
    if (usedLines.has(line) || usedEntries.has(entry)) {
      continue;
    }
    usedLines.add(line);
    usedEntries.add(entry);
    matches.push({
      line,
      referenceType: entries[entry].referenceType,
      referenceName: entries[entry].referenceName,
      score,
      reason: ref ? 'reference' : 'amount and date',
    });
  }

  return matches.sort((a, b) => a.line - b.line);
}
