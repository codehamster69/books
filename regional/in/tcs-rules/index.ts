/**
 * TCS (tax collected at source) on sales, as data: the goods of section
 * 394(1) of the Income-tax Act, 2025 with their collection codes, rates and
 * thresholds. The data lives in sections.json so that a CA can correct it
 * without touching code; see meta.json for how far it has been checked.
 */
import { isValidPan } from '../tds-rules';
import meta from './meta.json';
import sections from './sections.json';

export interface TcsSection {
  id: string;
  label: string;
  /** Income-tax Act, 1961 section, for reference */
  oldSection: string | null;
  /** Income-tax Act, 2025 section */
  newSection: string;
  /** Form 143 collection code (Annexure 2) */
  collectionCode: string;
  /** Percent */
  rate: number;
  /**
   * Sale value (including GST) a single sale must be above before tax
   * applies, on the whole value. Null: every sale.
   */
  threshold: number | null;
  /** `YYYY-MM-DD` */
  effectiveFrom: string;
  effectiveTo: string | null;
}

const allSections = sections as TcsSection[];

export const tcsRulesMeta = meta;

export function getTcsSections(): readonly TcsSection[] {
  return allSections;
}

/** Goods in force today, for pick lists */
export function getTcsSectionOptions() {
  return allSections
    .filter((section) => !section.effectiveTo)
    .map((section) => ({ value: section.id, label: section.label }));
}

/** The entry for a goods id in force on a date, if any. */
export function getTcsSection(
  id: string,
  date: string
): TcsSection | undefined {
  return allSections.find(
    (section) =>
      section.id === id &&
      section.effectiveFrom <= date &&
      (!section.effectiveTo || date <= section.effectiveTo)
  );
}

/**
 * Without the buyer's PAN: twice the rate or 5%, whichever is higher, but
 * not above 20% (section 397(2)(b)(ii) of the Income-tax Act, 2025).
 */
export function getTcsRate(section: TcsSection, pan: string): number {
  if (isValidPan(pan)) {
    return section.rate;
  }
  return Math.min(Math.max(section.rate * 2, 5), 20);
}

export interface TcsLine {
  section: TcsSection;
  /** Sale value of the line including its GST, in rupees */
  value: number;
}

export interface TcsResult {
  rate: number;
  /** Value tax was collected on */
  base: number;
  amount: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * TCS on one line of a sale. Goods with a threshold (motor vehicles and
 * luxury goods) are taxed on the whole value once a single sale is above it;
 * the rest are taxed on every sale. Negative values (returns) reverse tax.
 */
export function computeTcs(line: TcsLine, pan: string): TcsResult {
  const { section, value } = line;
  const threshold = section.threshold;
  if (threshold !== null && Math.abs(value) <= threshold) {
    return { rate: 0, base: 0, amount: 0 };
  }
  const rate = getTcsRate(section, pan);
  return { rate, base: round2(value), amount: round2((value * rate) / 100) };
}
