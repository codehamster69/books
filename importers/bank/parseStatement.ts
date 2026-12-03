/**
 * Reads a bank statement exported as CSV or Excel (already turned into a
 * matrix of cell strings) into dated, signed lines.
 *
 * Header names come from `statementFormats.json`, so supporting another bank
 * is a data change. Amounts stay exact: they are kept as decimal strings and
 * checked with bigint "units" (see utils/exactMoney), never summed as floats.
 */
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';
import formats from './statementFormats.json';

export type StatementColumn = keyof typeof formats.columns;
export type ColumnMap = Partial<Record<StatementColumn, number>>;

export interface StatementLine {
  /** Row number in the source file, counting from 1. */
  row: number;
  /** `YYYY-MM-DD` */
  date: string;
  description: string;
  reference: string;
  /** Signed decimal: money into the account is positive. */
  amount: string;
  /** Running balance printed by the bank, if any. */
  balance?: string;
}

export interface ParsedStatement {
  columns: ColumnMap;
  headerRow: number;
  lines: StatementLine[];
  warnings: string[];
  /** Balance before the first line, when the bank prints balances. */
  openingBalance?: string;
  closingBalance?: string;
  fromDate?: string;
  toDate?: string;
}

const scale = DEFAULT_MONEY_SCALE;

function normalizeHeader(text: string) {
  return text
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const synonyms = new Map<string, StatementColumn>();
for (const [column, names] of Object.entries(formats.columns)) {
  for (const name of names) {
    synonyms.set(normalizeHeader(name), column as StatementColumn);
  }
}

/** Maps a header row to columns, or returns undefined if it is not one. */
export function detectColumns(header: string[]): ColumnMap | undefined {
  const columns: ColumnMap = {};
  header.forEach((cell, index) => {
    const column = synonyms.get(normalizeHeader(cell ?? ''));
    // The first matching header wins (for example "Txn Date" before
    // "Value Date").
    if (column && columns[column] === undefined) {
      columns[column] = index;
    }
  });

  const hasAmount =
    columns.amount !== undefined ||
    (columns.withdrawal !== undefined && columns.deposit !== undefined);
  return columns.date !== undefined && hasAmount ? columns : undefined;
}

const months: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isoDate(year: number, month: number, day: number) {
  if (year < 100) {
    year += 2000;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Indian banks print day first. Accepts 31/12/2024, 31-12-24, 31.12.2024,
 * 31-Dec-2024, 31 Dec 24, 2024-12-31 and ISO date times.
 */
export function parseStatementDate(text: string): string | undefined {
  const value = text.trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(value);
  if (match) {
    return isoDate(+match[1], +match[2], +match[3]);
  }

  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/.exec(value);
  if (match) {
    return isoDate(+match[3], +match[2], +match[1]);
  }

  match =
    /^(\d{1,2})[\s/-]([A-Za-z]{3,4})[a-z]*[\s/,-]+(\d{2}|\d{4})(?:\s.*)?$/.exec(
      value
    );
  if (match) {
    const month = months[match[2].toLowerCase()];
    return month ? isoDate(+match[3], month, +match[1]) : undefined;
  }

  return undefined;
}

/**
 * Parses a printed amount into an unsigned or signed decimal string:
 * "1,23,456.70", "₹ 500", "(250.00)", "500.00 Dr", "-12". Empty cells and
 * dashes give undefined.
 */
export function parseStatementAmount(
  text: string
): { value: string; marker?: 'dr' | 'cr' } | undefined {
  let value = text.trim();
  if (!value || /^[-–—]+$/.test(value)) {
    return undefined;
  }

  let marker: 'dr' | 'cr' | undefined;
  const suffix = /(?<=[\d)\s])\s*(dr|cr)\.?$/i.exec(value);
  if (suffix) {
    marker = suffix[1].toLowerCase() as 'dr' | 'cr';
    value = value.slice(0, suffix.index);
  }

  let negative = false;
  const parenthesised = /^\((.*)\)$/.exec(value);
  if (parenthesised) {
    negative = true;
    value = parenthesised[1];
  }

  value = value.replace(/(?:inr|rs\.?|₹)/gi, '').replace(/[,\s]/g, '');
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  } else if (value.startsWith('+')) {
    value = value.slice(1);
  }

  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(value)) {
    return undefined;
  }

  const units = unitsFromDecimal(value, scale);
  return { value: unitsToDecimal(negative ? -units : units, scale), marker };
}

function cell(row: string[], index: number | undefined) {
  return index === undefined ? '' : String(row[index] ?? '').trim();
}

function signedAmount(
  row: string[],
  columns: ColumnMap
): { units: bigint } | { error: string } | undefined {
  if (columns.withdrawal !== undefined && columns.deposit !== undefined) {
    const withdrawal = parseStatementAmount(cell(row, columns.withdrawal));
    const deposit = parseStatementAmount(cell(row, columns.deposit));
    const out = withdrawal ? unitsFromDecimal(withdrawal.value, scale) : 0n;
    const into = deposit ? unitsFromDecimal(deposit.value, scale) : 0n;
    if (out !== 0n && into !== 0n) {
      return { error: 'has both a withdrawal and a deposit' };
    }
    if (out === 0n && into === 0n) {
      return undefined;
    }
    return { units: into !== 0n ? abs(into) : -abs(out) };
  }

  const amount = parseStatementAmount(cell(row, columns.amount));
  if (!amount) {
    return undefined;
  }

  const units = unitsFromDecimal(amount.value, scale);
  const direction = normalizeHeader(cell(row, columns.direction));
  const marker =
    amount.marker ??
    (formats.debitMarkers.includes(direction)
      ? 'dr'
      : formats.creditMarkers.includes(direction)
      ? 'cr'
      : undefined);

  if (marker === 'dr') {
    return { units: -abs(units) };
  }
  if (marker === 'cr') {
    return { units: abs(units) };
  }
  if (columns.direction !== undefined) {
    return { error: `has an unknown debit/credit marker "${direction}"` };
  }
  // A single signed amount column: negative is money out.
  return { units };
}

function abs(units: bigint) {
  return units < 0n ? -units : units;
}

function balanceUnits(text: string) {
  const balance = parseStatementAmount(text);
  if (!balance) {
    return undefined;
  }
  const units = unitsFromDecimal(balance.value, scale);
  // Banks print an overdrawn balance as "1,000.00 Dr".
  return balance.marker === 'dr' ? -abs(units) : units;
}

/**
 * Finds the header row (banks put account details above it), then reads
 * every dated row below it. Rows without a date, such as page footers and
 * "Opening Balance" lines, are skipped. Running balances, when present, are
 * checked line by line and give the opening and closing balance.
 */
export function parseStatement(
  matrix: string[][],
  options: { columns?: ColumnMap; headerRow?: number } = {}
): ParsedStatement {
  let headerRow = options.headerRow ?? -1;
  let columns = options.columns;
  if (!columns) {
    for (let index = 0; index < Math.min(matrix.length, 50); index++) {
      columns = detectColumns(matrix[index] ?? []);
      if (columns) {
        headerRow = index;
        break;
      }
    }
  }

  if (!columns) {
    throw new Error(
      'Could not find the header row. A bank statement needs a date column and either an amount column or withdrawal and deposit columns.'
    );
  }

  const lines: StatementLine[] = [];
  const warnings: string[] = [];

  for (let index = headerRow + 1; index < matrix.length; index++) {
    const row = (matrix[index] ?? []).map((value) => String(value ?? ''));
    const rowNumber = index + 1;
    const dateText = cell(row, columns.date);
    const date = dateText ? parseStatementDate(dateText) : undefined;
    if (!date) {
      if (dateText && row.some((value, i) => i !== columns!.date && value)) {
        warnings.push(`Row ${rowNumber}: skipped, "${dateText}" is not a date`);
      }
      continue;
    }

    const amount = signedAmount(row, columns);
    if (!amount) {
      warnings.push(`Row ${rowNumber}: skipped, no amount`);
      continue;
    }
    if ('error' in amount) {
      warnings.push(`Row ${rowNumber}: skipped, ${amount.error}`);
      continue;
    }

    const line: StatementLine = {
      row: rowNumber,
      date,
      description: cell(row, columns.description),
      reference: cell(row, columns.reference),
      amount: unitsToDecimal(amount.units, scale),
    };

    if (columns.balance !== undefined) {
      const balance = balanceUnits(cell(row, columns.balance));
      if (balance !== undefined) {
        line.balance = unitsToDecimal(balance, scale);
      }
    }

    lines.push(line);
  }

  if (!lines.length) {
    warnings.push('No transactions were found below the header row');
  }

  // Some banks list the newest transaction first.
  if (lines.length > 1 && lines[0].date > lines[lines.length - 1].date) {
    lines.reverse();
  }

  let previousBalance: bigint | undefined;
  let openingBalance: bigint | undefined;
  for (const line of lines) {
    if (line.balance === undefined) {
      continue;
    }
    const balance = unitsFromDecimal(line.balance, scale);
    const amount = unitsFromDecimal(line.amount, scale);
    if (previousBalance === undefined) {
      openingBalance = balance - amount;
    } else if (previousBalance + amount !== balance) {
      warnings.push(
        `Row ${line.row}: the printed balance does not follow from the previous transaction`
      );
    }
    previousBalance = balance;
  }

  const dates = lines.map(({ date }) => date).sort();
  return {
    columns,
    headerRow,
    lines,
    warnings,
    openingBalance:
      openingBalance === undefined
        ? undefined
        : unitsToDecimal(openingBalance, scale),
    closingBalance:
      previousBalance === undefined
        ? undefined
        : unitsToDecimal(previousBalance, scale),
    fromDate: dates[0],
    toDate: dates[dates.length - 1],
  };
}
