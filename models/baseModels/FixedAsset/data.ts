import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { DepreciableAsset, DepreciationMethod } from './depreciation';

/** Fields of a FixedAsset needed for depreciation */
export const assetFields = [
  'name',
  'cost',
  'purchaseDate',
  'putToUseDate',
  'openingDepreciation',
  'openingDate',
  'method',
  'usefulLifeYears',
  'residualPercent',
  'ratePercent',
  'saleDate',
  'saleAmount',
  'depreciationAccount',
  'accumulatedDepreciationAccount',
];

/** A Money value, or the string a money column holds, in whole paise */
export function toPaise(value: unknown): number {
  const amount =
    typeof value === 'object' && value
      ? (value as { float: number }).float
      : Number(value || 0);
  return Math.round(amount * 100);
}

export function toDay(value: unknown): string | undefined {
  if (!value) {
    return undefined;
  }
  return value instanceof Date
    ? DateTime.fromJSDate(value).toISODate()
    : String(value).slice(0, 10);
}

/** A stored row or a FixedAsset document as input for the computation */
export function toDepreciableAsset(
  row: Record<string, unknown>
): DepreciableAsset {
  return {
    cost: toPaise(row.cost),
    purchaseDate: toDay(row.purchaseDate)!,
    putToUseDate: toDay(row.putToUseDate)!,
    openingDepreciation: toPaise(row.openingDepreciation),
    openingDate: toDay(row.openingDate),
    method: row.method as DepreciationMethod,
    usefulLifeYears: Number(row.usefulLifeYears ?? 0),
    residualPercent: Number(row.residualPercent ?? 0),
    ratePercent: Number(row.ratePercent ?? 0),
    saleDate: toDay(row.saleDate),
  };
}

/** The company's financial year that starts in the calendar year `year` */
export async function getBookYear(fyo: Fyo, year: number) {
  const value = await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'fiscalYearStart'
  );
  const start = DateTime.fromISO(toDay(value)!);
  const from = DateTime.local(year, start.month, start.day);
  return {
    fyStart: from.toISODate(),
    fyEnd: from.plus({ years: 1 }).minus({ days: 1 }).toISODate(),
  };
}

/** Submitted, uncancelled depreciation entries: year start to entry name */
export async function getPostedDepreciation(
  fyo: Fyo
): Promise<Map<string, string>> {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.JournalEntry, {
    fields: ['name', 'depreciationYear'],
    filters: {
      submitted: true,
      cancelled: false,
      entryType: 'Depreciation Entry',
    },
  });
  return new Map(
    rows
      .filter((row) => row.depreciationYear)
      .map((row) => [String(row.depreciationYear), String(row.name)])
  );
}
