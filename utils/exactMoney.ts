/**
 * Exact money arithmetic for reports.
 *
 * Currency fields are stored as decimal text with a fixed number of
 * fraction digits (pesa's internal precision, 11 by default), for example
 * "4062.50000000000" or "-12.34500000000". Summing them with
 * `cast(x as real)` or JavaScript numbers drifts (4062.5000000000778).
 *
 * Instead, each value is split in SQL into an integer whole part and an
 * integer fraction part scaled to `scale` digits. Both are summed as SQLite
 * 64-bit integers, which is exact, and the fraction carry is folded into the
 * whole part before the result leaves the database. In JavaScript the pair
 * becomes a single bigint of "units" (value * 10^scale), which is exact at
 * any size.
 *
 * Limits: a fraction sum overflows (SQLite raises an error, it does not wrap)
 * only past about 92 million rows at scale 11. Digits beyond `scale` in a
 * stored value are truncated.
 */

export const DEFAULT_MONEY_SCALE = 11;

export type ExactDecimal = { units: bigint; scale: number };

/** Read legacy SQLite money, including the exponent form of numeric values. */
export function decimalFromText(text: string | null): ExactDecimal {
  if (!text?.trim()) {
    return { units: 0n, scale: 0 };
  }

  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text.trim());
  const [, sign, whole, fraction = '', exponent] = parts ?? [];
  const shift = Number(exponent ?? '0');
  if (
    (!whole && !fraction) ||
    !Number.isInteger(shift) ||
    Math.abs(shift) > 400
  ) {
    throw new Error('Invalid accounting ledger amount');
  }

  // SQLite renders values such as 1e-11 as 1.0e-11. The extra zero in
  // the mantissa does not indicate an extra decimal place in the ledger.
  const fractionDigits =
    exponent === undefined ? fraction : fraction.replace(/0+$/, '');
  const scale = fractionDigits.length - shift;
  const units = BigInt(`${sign}${whole || '0'}${fractionDigits}`);
  return scale < 0
    ? { units: units * 10n ** BigInt(-scale), scale: 0 }
    : { units, scale };
}

export function addDecimals(
  left: ExactDecimal,
  right: ExactDecimal
): ExactDecimal {
  const scale = Math.max(left.scale, right.scale);
  return {
    units:
      left.units * 10n ** BigInt(scale - left.scale) +
      right.units * 10n ** BigInt(scale - right.scale),
    scale,
  };
}

export function decimalToText(value: ExactDecimal, minScale: number): string {
  const scale = Math.max(value.scale, minScale);
  return formatUnits(value.units * 10n ** BigInt(scale - value.scale), scale);
}

/** Exact sum, as returned by SQL: value = whole + frac / 10^scale */
export interface ExactSumParts {
  whole: number | bigint | string | null;
  frac: number | bigint | string | null;
}

export type MoneyTerm = { column: string; sign: 1 | -1; absolute?: boolean };

const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

function assertScale(scale: number) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 15) {
    throw new Error(`invalid money scale ${scale}`);
  }
}

function assertColumn(column: string) {
  if (!COLUMN_RE.test(column)) {
    throw new Error(`invalid column name ${column}`);
  }
}

/**
 * SQL expressions that split one decimal-text column into signed integer
 * whole and fraction parts. `column` must be a plain identifier.
 */
export function sqlMoneyParts(
  column: string,
  scale: number = DEFAULT_MONEY_SCALE
): { whole: string; frac: string } {
  assertColumn(column);
  assertScale(scale);

  // General path: any plain decimal text, with or without sign or dot
  const v = `trim(coalesce(${column}, '0'))`;
  const sign = `(case when substr(${v}, 1, 1) = '-' then -1 else 1 end)`;
  const abs = `ltrim(ltrim(${v}, '-'), '+')`;
  const dot = `instr(${abs}, '.')`;
  const wholeText = `(case when ${dot} > 0 then substr(${abs}, 1, ${dot} - 1) else ${abs} end)`;
  const fracText = `(case when ${dot} > 0 then substr(${abs}, ${dot} + 1) else '' end)`;
  const padded = `substr(${fracText} || '${'0'.repeat(scale)}', 1, ${scale})`;
  const slowWhole = `(${sign} * cast(${wholeText} as integer))`;
  const slowFrac = `(${sign} * cast(${padded} as integer))`;

  if (scale === 0) {
    return { whole: slowWhole, frac: '0' };
  }

  /**
   * Fast path for pesa's own store format, "-?digits.<scale digits>",
   * which is every value the app writes. CAST takes the leading integer
   * ("-12.345" -> -12, "-0.5" -> 0) and the fraction is the last `scale`
   * characters, signed like the value. About 3x faster than the general
   * path on a million rows.
   */
  const canonical = `(${column} glob '[0-9-]*' and substr(${column}, -${
    scale + 1
  }, 1) = '.')`;
  const fastSign = `(case when substr(${column}, 1, 1) = '-' then -1 else 1 end)`;
  const fastFrac = `(${fastSign} * cast(substr(${column}, -${scale}) as integer))`;

  return {
    whole: `(case when ${canonical} then cast(${column} as integer) else ${slowWhole} end)`,
    frac: `(case when ${canonical} then ${fastFrac} else ${slowFrac} end)`,
  };
}

/**
 * Aggregate SQL for the exact sum of one or more signed money columns,
 * e.g. debit - credit. Returns two select expressions, `<alias>Whole` and
 * `<alias>Frac`, already normalised so that |frac| < 10^scale.
 */
export function sqlExactSum(
  terms: MoneyTerm[],
  alias: string,
  scale: number = DEFAULT_MONEY_SCALE
): string {
  assertColumn(alias);
  if (!terms.length) {
    throw new Error('sqlExactSum needs at least one term');
  }

  const wholes: string[] = [];
  const fracs: string[] = [];
  for (const { column, sign, absolute } of terms) {
    const parts = sqlMoneyParts(column, scale);
    const op = sign === -1 ? '-' : '+';
    wholes.push(`${op} ${absolute ? `abs(${parts.whole})` : parts.whole}`);
    fracs.push(`${op} ${absolute ? `abs(${parts.frac})` : parts.frac}`);
  }

  const wholeSum = `coalesce(sum(0 ${wholes.join(' ')}), 0)`;
  const fracSum = `coalesce(sum(0 ${fracs.join(' ')}), 0)`;
  const base = `1${'0'.repeat(scale)}`;

  return [
    `${wholeSum} + ${fracSum} / ${base} as ${alias}Whole`,
    `${fracSum} % ${base} as ${alias}Frac`,
  ].join(', ');
}

function toBigInt(value: number | bigint | string | null): bigint {
  if (value === null || value === undefined) {
    return 0n;
  }

  if (typeof value === 'bigint') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`unsafe integer in exact sum: ${value}`);
    }
    return BigInt(value);
  }

  return BigInt(value);
}

/** Combine SQL whole and fraction parts into exact units. */
export function unitsFromParts(
  whole: ExactSumParts['whole'],
  frac: ExactSumParts['frac'],
  scale: number = DEFAULT_MONEY_SCALE
): bigint {
  assertScale(scale);
  return toBigInt(whole) * 10n ** BigInt(scale) + toBigInt(frac);
}

/** Parse a decimal string ("-12.345") into exact units. */
export function unitsFromDecimal(
  value: string | number | null | undefined,
  scale: number = DEFAULT_MONEY_SCALE
): bigint {
  assertScale(scale);
  if (value === null || value === undefined || value === '') {
    return 0n;
  }

  let text = typeof value === 'number' ? numberToDecimal(value) : value.trim();
  let sign = 1n;
  if (text.startsWith('-')) {
    sign = -1n;
    text = text.slice(1);
  } else if (text.startsWith('+')) {
    text = text.slice(1);
  }

  if (!/^\d*(\.\d*)?$/.test(text)) {
    throw new Error(`not a decimal number: ${String(value)}`);
  }

  const [wholeText, fracText = ''] = text.split('.');
  const whole = BigInt(wholeText || '0');
  const frac = BigInt((fracText + '0'.repeat(scale)).slice(0, scale) || '0');
  return sign * (whole * 10n ** BigInt(scale) + frac);
}

function numberToDecimal(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`not a finite number: ${value}`);
  }

  // String() gives the shortest round-trip form (0.3, not 0.2999…); only
  // tiny values use exponent notation, which toFixed spells out.
  const text = String(value);
  return text.includes('e') ? value.toFixed(20) : text;
}

/** Exact units back to a plain decimal string with `scale` fraction digits. */
export function unitsToDecimal(
  units: bigint,
  scale: number = DEFAULT_MONEY_SCALE
): string {
  assertScale(scale);
  return formatUnits(units, scale);
}

function formatUnits(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units)
    .toString()
    .padStart(scale + 1, '0');

  const whole = digits.slice(0, digits.length - scale);
  const frac = digits.slice(digits.length - scale);
  const text = scale ? `${whole}.${frac}` : whole;
  return negative ? `-${text}` : text;
}

/** For display and charts only: the one place units become a float. */
export function unitsToNumber(
  units: bigint,
  scale: number = DEFAULT_MONEY_SCALE
): number {
  return Number(unitsToDecimal(units, scale));
}
