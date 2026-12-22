import { Fyo, t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import type { JournalEntry } from '../JournalEntry/JournalEntry';
import {
  assetFields,
  getBookYear,
  getPostedDepreciation,
  toDepreciableAsset,
} from './data';
import { AssetYear, getAssetYear } from './depreciation';

export interface ScheduleLine extends AssetYear {
  asset: string;
  depreciationAccount: string;
  accumulatedDepreciationAccount: string;
}

export async function getDepreciationSchedule(
  fyo: Fyo,
  year: number
): Promise<ScheduleLine[]> {
  const { fyStart, fyEnd } = await getBookYear(fyo, year);
  const rows = await fyo.db.getAllRaw(ModelNameEnum.FixedAsset, {
    fields: assetFields,
    orderBy: 'name',
    order: 'asc',
  });
  const lines: ScheduleLine[] = [];
  for (const row of rows) {
    const line = getAssetYear(toDepreciableAsset(row), fyStart, fyEnd);
    if (line) {
      lines.push({
        ...line,
        asset: String(row.name),
        depreciationAccount: String(row.depreciationAccount),
        accumulatedDepreciationAccount: String(
          row.accumulatedDepreciationAccount
        ),
      });
    }
  }
  return lines;
}

/** Posts one submitted journal entry for the year's depreciation. */
export async function postDepreciation(
  fyo: Fyo,
  year: number
): Promise<string> {
  const { fyStart, fyEnd } = await getBookYear(fyo, year);
  if (fyEnd >= DateTime.local().toISODate()) {
    throw new ValidationError(
      t`Depreciation can be posted after the financial year ends.`
    );
  }
  const existing = (await getPostedDepreciation(fyo)).get(fyStart);
  if (existing) {
    throw new ValidationError(
      t`Depreciation for this year is already posted in ${existing}.`
    );
  }

  const groups = new Map<
    string,
    { debit: string; credit: string; paise: number }
  >();
  for (const line of await getDepreciationSchedule(fyo, year)) {
    if (!line.depreciation) {
      continue;
    }
    const debit = line.depreciationAccount;
    const credit = line.accumulatedDepreciationAccount;
    const key = JSON.stringify([debit, credit]);
    const group = groups.get(key) ?? { debit, credit, paise: 0 };
    group.paise += line.depreciation;
    groups.set(key, group);
  }
  if (!groups.size) {
    throw new ValidationError(
      t`There is no depreciation to post for this year.`
    );
  }

  const entry = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Depreciation Entry',
    date: DateTime.fromISO(fyEnd).toJSDate(),
    depreciationYear: fyStart,
    userRemark: t`Depreciation from ${fyStart} to ${fyEnd}`,
  }) as JournalEntry;
  for (const { debit, credit, paise } of groups.values()) {
    const amount = fyo.pesa(paise / 100);
    await entry.append('accounts', { account: debit, debit: amount });
    await entry.append('accounts', { account: credit, credit: amount });
  }
  await entry.sync();
  try {
    await entry.submit();
  } catch (error) {
    await entry.delete();
    throw error;
  }
  return entry.name!;
}
