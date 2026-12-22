/**
 * Book depreciation of one asset, financial year by financial year. Pure:
 * no database, amounts in whole paise, dates as `YYYY-MM-DD`.
 *
 * - A year's charge is pro-rata by the days in use in that year, from the
 *   put to use date (or the opening date of a migrated asset) up to the day
 *   before the sale.
 * - Straight Line: (cost - residual value) / useful life. The year in which
 *   the useful life ends takes whatever is left, so rounding is absorbed.
 * - Written Down Value: rate on the value at the start of the year.
 */
import { DateTime } from 'luxon';

export type DepreciationMethod = 'Straight Line' | 'Written Down Value';

export interface DepreciableAsset {
  cost: number;
  purchaseDate: string;
  putToUseDate: string;
  /** Depreciation already charged before `openingDate` */
  openingDepreciation: number;
  openingDate?: string;
  method: DepreciationMethod;
  usefulLifeYears: number;
  /** Straight Line only */
  residualPercent: number;
  /** Written Down Value only */
  ratePercent: number;
  saleDate?: string;
}

export interface AssetYear {
  openingCost: number;
  additions: number;
  disposals: number;
  closingCost: number;
  openingAccumulated: number;
  depreciation: number;
  /** Accumulated depreciation that leaves the register with a sold asset */
  removedOnSale: number;
  closingAccumulated: number;
  netBookValue: number;
}

export const dayBefore = (date: string) =>
  DateTime.fromISO(date).minus({ days: 1 }).toISODate();

const daysInclusive = (from: string, to: string) =>
  Math.round(
    DateTime.fromISO(to, { zone: 'utc' }).diff(
      DateTime.fromISO(from, { zone: 'utc' }),
      'days'
    ).days
  ) + 1;

export function getDepreciableAmount(asset: DepreciableAsset): number {
  if (asset.method !== 'Straight Line') {
    return asset.cost;
  }
  return asset.cost - Math.round((asset.cost * asset.residualPercent) / 100);
}

/** Last day of a Straight Line asset's useful life */
export function getLifeEnd(asset: DepreciableAsset): string {
  return DateTime.fromISO(asset.putToUseDate)
    .plus({ months: Math.round(asset.usefulLifeYears * 12) })
    .minus({ days: 1 })
    .toISODate();
}

function getCharge(
  asset: DepreciableAsset,
  accumulated: number,
  fyStart: string,
  fyEnd: string
): number {
  let from = asset.putToUseDate;
  if (asset.openingDate && asset.openingDate > from) {
    from = asset.openingDate;
  }
  from = from > fyStart ? from : fyStart;
  let to = fyEnd;
  if (asset.saleDate && dayBefore(asset.saleDate) < to) {
    to = dayBefore(asset.saleDate);
  }
  if (from > to) {
    return 0;
  }

  const share = daysInclusive(from, to) / daysInclusive(fyStart, fyEnd);
  const remaining = Math.max(getDepreciableAmount(asset) - accumulated, 0);
  let charge: number;
  if (asset.method === 'Straight Line') {
    charge =
      to >= getLifeEnd(asset)
        ? remaining
        : Math.round(
            (getDepreciableAmount(asset) / asset.usefulLifeYears) * share
          );
  } else {
    charge = Math.round(((remaining * asset.ratePercent) / 100) * share);
  }
  return Math.min(charge, remaining);
}

/**
 * The asset's line in the schedule of the year `fyStart` to `fyEnd`, or null
 * if it is not on the register in that year.
 */
export function getAssetYear(
  asset: DepreciableAsset,
  fyStart: string,
  fyEnd: string
): AssetYear | null {
  const { cost, purchaseDate, saleDate, openingDate } = asset;
  if (
    purchaseDate > fyEnd ||
    (saleDate && saleDate < fyStart) ||
    (openingDate && openingDate > fyEnd)
  ) {
    return null;
  }

  // Walk from the first year in use, so each year builds on the one before.
  const first = openingDate ?? asset.putToUseDate;
  const start = DateTime.fromISO(fyStart);
  let back = 0;
  while (start.minus({ years: back }).toISODate() > first) {
    back += 1;
  }

  let accumulated = asset.openingDepreciation;
  for (; back > 0; back--) {
    const from = start.minus({ years: back });
    accumulated += getCharge(
      asset,
      accumulated,
      from.toISODate(),
      from.plus({ years: 1 }).minus({ days: 1 }).toISODate()
    );
  }

  const depreciation = getCharge(asset, accumulated, fyStart, fyEnd);
  const sold = !!saleDate && saleDate <= fyEnd;
  const openingCost = purchaseDate < fyStart ? cost : 0;
  const additions = cost - openingCost;
  const disposals = sold ? cost : 0;
  const closingCost = cost - disposals;
  const removedOnSale = sold ? accumulated + depreciation : 0;
  const closingAccumulated = accumulated + depreciation - removedOnSale;
  return {
    openingCost,
    additions,
    disposals,
    closingCost,
    openingAccumulated: accumulated,
    depreciation,
    removedOnSale,
    closingAccumulated,
    netBookValue: closingCost - closingAccumulated,
  };
}
