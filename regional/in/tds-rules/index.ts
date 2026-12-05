/**
 * TDS (tax deducted at source) sections as data: rates, thresholds and the
 * section labels of both Income-tax Acts. The data lives in sections.json so
 * that a CA can correct it without touching code; see meta.json for how far
 * it has been checked.
 */
import meta from './meta.json';
import sections from './sections.json';

export type TdsBasis = 'whole' | 'excess';
export type PayeeKind = 'individual' | 'other';

export interface TdsSection {
  id: string;
  label: string;
  /** Income-tax Act, 1961 section, used for bills before the 2025 Act */
  oldSection: string;
  /** Income-tax Act, 2025 section */
  newSection: string;
  paymentCodes: Record<PayeeKind, string>;
  /** Percent, by payee kind */
  rates: Record<PayeeKind, number>;
  /** Percent when the payee has no PAN (the higher of this and the rate) */
  noPanRate: number;
  /** One bill above this is taxed even when the year's total is not */
  singleThreshold: number | null;
  /** Once the financial year's total to the payee is above this, tax applies */
  annualThreshold: number | null;
  /**
   * whole: once a threshold is crossed, the whole amount is taxed, including
   * earlier bills of the year that were not. excess: only the part of the
   * year's total above the annual threshold is taxed.
   */
  basis: TdsBasis;
  /** `YYYY-MM-DD` */
  effectiveFrom: string;
  effectiveTo: string | null;
}

const allSections = sections as TdsSection[];

export function getTdsSections(): readonly TdsSection[] {
  return allSections;
}

/** Sections in force today, for pick lists */
export function getTdsSectionOptions() {
  return allSections
    .filter((section) => !section.effectiveTo)
    .map((section) => ({
      value: section.id,
      label: `${section.label} (${section.oldSection})`,
    }));
}

/** The entry for a section id in force on a date, if any. */
export function getTdsSection(
  id: string,
  date: string
): TdsSection | undefined {
  return allSections.find(
    (section) =>
      section.id === id &&
      section.effectiveFrom <= date &&
      (!section.effectiveTo || date <= section.effectiveTo)
  );
}

/** The section label of the Act in force on a date, e.g. 194C or 393(1)... */
export function getSectionLabel(section: TdsSection, date: string): string {
  return date < meta.actChangeDate ? section.oldSection : section.newSection;
}

// The fourth letter is the holder type; Protean's FVU 1.2 rejects any
// other letter there (T-FV-2030).
const panPattern = /^[A-Z]{3}[ABCFGHJKLPT][A-Z][0-9]{4}[A-Z]$/;

export function isValidPan(pan: string): boolean {
  return panPattern.test(pan.trim().toUpperCase());
}

/** An individual's PAN (holder type P), as the person responsible needs. */
export function isIndividualPan(pan: string): boolean {
  return isValidPan(pan) && pan.trim().toUpperCase()[3] === 'P';
}

/**
 * TAN shape plus its check letter, as Protean's FVU 1.2 tests it (T-FV-1010):
 * the five digits modulo 7 pick the last letter, 0 for A or H, 1 for B or I,
 * and so on to 6 for G or N. Catches most mistyped TANs before the FVU does.
 */
export function isValidTan(tan: string): boolean {
  const value = tan.trim().toUpperCase();
  const match = /^[A-Z]{4}([0-9]{5})([A-Z])$/.exec(value);
  if (!match) {
    return false;
  }
  const remainder = Number(match[1]) % 7;
  const letter = match[2].charCodeAt(0) - 65;
  return letter === remainder || letter === remainder + 7;
}

/** The PAN inside a GSTIN (characters 3 to 12), or '' */
export function getPanFromGstin(gstin: string): string {
  const pan = gstin.trim().toUpperCase().slice(2, 12);
  return isValidPan(pan) ? pan : '';
}

/**
 * Individuals and HUFs (4th PAN character P or H) get the lower rate of
 * sections that have one.
 */
export function getPayeeKind(pan: string): PayeeKind {
  const kind = pan.trim().toUpperCase()[3];
  return kind === 'P' || kind === 'H' ? 'individual' : 'other';
}

/** `YYYY-MM-DD` of 1 April starting the Indian financial year of a date */
export function getFinancialYearStart(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return `${month >= 4 ? year : year - 1}-04-01`;
}

export interface TdsInput {
  section: TdsSection;
  /** This bill's value before GST, in rupees */
  base: number;
  /** The payee's PAN, or '' */
  pan: string;
  /** Total value of earlier bills this financial year, same payee and section */
  priorBase: number;
  /** Of those, the value no tax was deducted on */
  priorUntaxedBase: number;
}

export interface TdsResult {
  /** Percent applied */
  rate: number;
  /** Value the tax is worked out on: this bill, plus earlier untaxed bills */
  taxedBase: number;
  /** Tax, rounded to the nearest rupee */
  amount: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Tax to deduct on one bill. Amounts are rupees; the result is rounded to
 * the nearest rupee, as returns and challans are in whole rupees.
 */
export function computeTds({
  section,
  base,
  pan,
  priorBase,
  priorUntaxedBase,
}: TdsInput): TdsResult {
  const hasPan = isValidPan(pan);
  const kindRate = section.rates[hasPan ? getPayeeKind(pan) : 'other'];
  const rate = hasPan ? kindRate : Math.max(kindRate, section.noPanRate);
  const none = { rate, taxedBase: 0, amount: 0 };
  if (base <= 0) {
    return none;
  }

  const total = priorBase + base;
  let taxedBase = 0;
  if (section.basis === 'excess') {
    const limit = section.annualThreshold ?? 0;
    taxedBase = Math.max(0, total - limit) - Math.max(0, priorBase - limit);
  } else {
    const overSingle =
      section.singleThreshold !== null && base > section.singleThreshold;
    const overAnnual =
      section.annualThreshold !== null && total > section.annualThreshold;
    if (overAnnual) {
      taxedBase = base + priorUntaxedBase;
    } else if (overSingle) {
      taxedBase = base;
    }
  }

  taxedBase = round2(taxedBase);
  return {
    rate,
    taxedBase,
    amount: Math.round((taxedBase * rate) / 100),
  };
}
