/**
 * Schedule III, Division I, general instruction 4: figures are rounded off
 * according to the company's total income, in one unit throughout. Figures
 * are kept exact and rounded only when shown.
 */
import { t } from 'fyo';
import { unitsToDecimal } from 'utils/exactMoney';

export type ShowIn =
  | 'rupees'
  | 'hundreds'
  | 'thousands'
  | 'lakhs'
  | 'millions'
  | 'crores';

export const SHOW_IN: Record<ShowIn, { label: string; size: bigint }> = {
  rupees: { label: t`Rupees`, size: 1n },
  hundreds: { label: t`Hundreds`, size: 100n },
  thousands: { label: t`Thousands`, size: 1000n },
  lakhs: { label: t`Lakhs`, size: 100000n },
  millions: { label: t`Millions`, size: 1000000n },
  crores: { label: t`Crores`, size: 10000000n },
};

const HUNDRED_CRORE = 1000000000n;

/** `units` in the books' smallest unit; the result has two decimals */
export function roundTo(units: bigint, scale: number, showIn: ShowIn): string {
  const divisor = SHOW_IN[showIn].size * 10n ** BigInt(scale);
  const magnitude = (units < 0n ? -units : units) * 100n;
  const hundredths = (magnitude * 2n + divisor) / (divisor * 2n);
  return unitsToDecimal(units < 0n ? -hundredths : hundredths, 2);
}

export function getRoundingHint(totalIncome: bigint, scale: number): string {
  return totalIncome < HUNDRED_CRORE * 10n ** BigInt(scale)
    ? t`Total income is below 100 crore rupees, so Schedule III asks for figures in hundreds, thousands, lakhs or millions.`
    : t`Total income is 100 crore rupees or more, so Schedule III asks for figures in lakhs, millions or crores.`;
}
