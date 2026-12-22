/**
 * Income-tax depreciation by block of assets. Rates live in blocks.json so
 * that a CA can correct them without touching code; see meta.json for how far
 * they have been checked. The computation is pure: amounts in whole paise,
 * dates as `YYYY-MM-DD`, financial years April to March named by the calendar
 * year they start in.
 */
import { DateTime } from 'luxon';
import blocks from './blocks.json';
import meta from './meta.json';

export interface TaxBlock {
  id: string;
  label: string;
  /** Percent of written down value per year */
  rate: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

const allBlocks = blocks as TaxBlock[];

export const depreciationRulesMeta = meta;

export function getTaxBlockOptions() {
  return allBlocks
    .filter((block) => !block.effectiveTo)
    .map(({ id, label, rate }) => ({
      value: id,
      label: `${label} (${rate}%)`,
    }));
}

/** The block's entry in force on a date, or its latest one without a date */
export function getTaxBlock(id: string, date?: string): TaxBlock | undefined {
  return allBlocks.find(
    (block) =>
      block.id === id &&
      (date
        ? block.effectiveFrom <= date &&
          (!block.effectiveTo || date <= block.effectiveTo)
        : !block.effectiveTo)
  );
}

export interface TaxAsset {
  cost: number;
  purchaseDate: string;
  putToUseDate: string;
  saleDate?: string;
  saleAmount: number;
}

export interface BlockYear {
  year: number;
  rate: number;
  openingWdv: number;
  /** Added and used for 180 days or more in the year */
  additionsFull: number;
  /** Added and used for less than 180 days: half the rate */
  additionsHalf: number;
  saleProceeds: number;
  depreciation: number;
  closingWdv: number;
  shortTermGain: number;
}

export function getFinancialYear(date: string): number {
  const year = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= 4 ? year : year - 1;
}

/** The date an asset enters its block: first use, or its sale if never used */
function additionDate(asset: TaxAsset) {
  return asset.saleDate && asset.saleDate < asset.putToUseDate
    ? asset.saleDate
    : asset.putToUseDate;
}

/** Half rate applies to assets acquired in the year and used under 180 days */
function isHalfRate(asset: TaxAsset, year: number): boolean {
  if (getFinancialYear(asset.purchaseDate) !== year) {
    return false;
  }
  const end = DateTime.fromISO(`${year + 1}-03-31`, { zone: 'utc' });
  const from = DateTime.fromISO(asset.putToUseDate, { zone: 'utc' });
  return Math.round(end.diff(from, 'days').days) + 1 < 180;
}

/**
 * One block's figures for the financial year `year`, chaining each year's
 * closing value into the next from the block's opening value (or, without
 * one, from the year of its first asset). Null before that first year or
 * when there is no rate for the year.
 */
export function getBlockYear(
  blockId: string,
  assets: TaxAsset[],
  year: number,
  opening?: { year: number; wdv: number }
): BlockYear | null {
  const first =
    opening?.year ??
    Math.min(...assets.map((a) => getFinancialYear(additionDate(a))));
  if (!(first <= year)) {
    return null;
  }

  let wdv = opening?.wdv ?? 0;
  let result: BlockYear | null = null;
  for (let fy = first; fy <= year; fy++) {
    const block = getTaxBlock(blockId, `${fy}-04-01`);
    if (!block) {
      return null;
    }

    let additionsFull = 0;
    let additionsHalf = 0;
    let saleProceeds = 0;
    for (const asset of assets) {
      // Assets in use before the opening year are inside the opening value.
      if (getFinancialYear(additionDate(asset)) === fy) {
        if (isHalfRate(asset, fy)) {
          additionsHalf += asset.cost;
        } else {
          additionsFull += asset.cost;
        }
      }
      if (asset.saleDate && getFinancialYear(asset.saleDate) === fy) {
        saleProceeds += asset.saleAmount;
      }
    }

    const value = wdv + additionsFull + additionsHalf - saleProceeds;
    const base = Math.max(value, 0);
    // Sale proceeds reduce the full-rate part first.
    const half = Math.min(additionsHalf, base);
    const depreciation =
      Math.round(((base - half) * block.rate) / 100) +
      Math.round((half * block.rate) / 200);
    result = {
      year: fy,
      rate: block.rate,
      openingWdv: wdv,
      additionsFull,
      additionsHalf,
      saleProceeds,
      depreciation,
      closingWdv: base - depreciation,
      shortTermGain: Math.max(-value, 0),
    };
    wdv = result.closingWdv;
  }
  return result;
}
