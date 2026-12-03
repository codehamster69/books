import type { Fyo } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';

/** `YYYY-MM-DD` in local time, or '' when there is no date. */
export function localDay(value: unknown): string {
  if (value instanceof Date) {
    return DateTime.fromJSDate(value).toISODate() ?? '';
  }
  if (typeof value === 'string' && value) {
    return DateTime.fromISO(value).toISODate() ?? '';
  }
  return '';
}

/** A batch can be sold up to and including its expiry date. */
export function isExpired(expiryDate: unknown, onDate: unknown) {
  const expiry = localDay(expiryDate);
  const day = localDay(onDate) || localDay(new Date());
  return !!expiry && expiry < day;
}

/**
 * The batch to sell first: the one expiring soonest that has not expired
 * by `onDate` and has stock (at `location` when given). Batches without an
 * expiry date come last.
 */
export async function getFirstExpiringBatch(
  fyo: Fyo,
  item: string,
  location: string | undefined,
  onDate: unknown
): Promise<string | undefined> {
  const batches = (await fyo.db.getAllRaw(ModelNameEnum.Batch, {
    fields: ['name', 'expiryDate'],
    filters: { item },
  })) as { name: string; expiryDate: string | null }[];

  const candidates = batches
    .filter((batch) => !isExpired(batch.expiryDate, onDate))
    .sort((a, b) => {
      const x = localDay(a.expiryDate) || '9999-12-31';
      const y = localDay(b.expiryDate) || '9999-12-31';
      return x.localeCompare(y) || a.name.localeCompare(b.name);
    });

  for (const batch of candidates) {
    const quantity = await fyo.db.getStockQuantity(
      item,
      location,
      undefined,
      undefined,
      batch.name
    );
    if ((quantity ?? 0) > 0) {
      return batch.name;
    }
  }
  return undefined;
}

interface OutwardDoc {
  fyo: Fyo;
  schemaName: string;
  date?: Date | string;
  isReturn?: boolean;
  returnAgainst?: string;
  items?: { idx?: number; item?: string; batch?: string }[];
}

/**
 * Expired batches cannot be sold or shipped. Returns, purchase returns and
 * stock movements (moving expired stock out to be scrapped) are allowed.
 */
export async function validateBatchExpiry(doc: OutwardDoc) {
  const outward =
    doc.schemaName === ModelNameEnum.SalesInvoice ||
    doc.schemaName === ModelNameEnum.Shipment;
  if (!outward || doc.returnAgainst || doc.isReturn) {
    return;
  }

  for (const row of doc.items ?? []) {
    if (!row.batch) {
      continue;
    }
    const expiryDate = await doc.fyo.getValue(
      ModelNameEnum.Batch,
      row.batch,
      'expiryDate'
    );
    if (isExpired(expiryDate, doc.date)) {
      throw new ValidationError(
        doc.fyo.t`Row ${(row.idx ?? 0) + 1}: batch ${row.batch} of ${
          row.item ?? ''
        } expired on ${doc.fyo.format(expiryDate as Date, 'Date')}`
      );
    }
  }
}

export interface BatchStock {
  batch: string;
  item: string;
  expiryDate: string;
  /** Days from `onDate` to expiry; negative once expired */
  daysLeft: number | null;
  quantity: number;
}

/**
 * Batches still in stock, soonest expiry first. With `withinDays`, only
 * those expiring within that many days of `onDate` (expired ones included).
 */
export async function getBatchStock(
  fyo: Fyo,
  onDate: string,
  withinDays?: number
): Promise<BatchStock[]> {
  const entries = (await fyo.db.getAllRaw(ModelNameEnum.StockLedgerEntry, {
    fields: ['batch', 'item', 'quantity'],
  })) as { batch: string | null; item: string; quantity: number }[];

  const stock = new Map<string, { item: string; quantity: number }>();
  for (const { batch, item, quantity } of entries) {
    if (!batch) {
      continue;
    }
    const entry = stock.get(batch) ?? { item, quantity: 0 };
    entry.quantity += Number(quantity);
    stock.set(batch, entry);
  }

  const batches = (await fyo.db.getAllRaw(ModelNameEnum.Batch, {
    fields: ['name', 'expiryDate'],
  })) as { name: string; expiryDate: string | null }[];
  const day = DateTime.fromISO(onDate);

  const rows: BatchStock[] = [];
  for (const { name, expiryDate } of batches) {
    const entry = stock.get(name);
    const quantity = Math.round((entry?.quantity ?? 0) * 1e6) / 1e6;
    if (!entry || quantity <= 0) {
      continue;
    }
    const expiry = localDay(expiryDate);
    const daysLeft = expiry
      ? Math.round(DateTime.fromISO(expiry).diff(day, 'days').days)
      : null;
    if (
      withinDays !== undefined &&
      (daysLeft === null || daysLeft > withinDays)
    ) {
      continue;
    }
    rows.push({
      batch: name,
      item: entry.item,
      expiryDate: expiry,
      daysLeft,
      quantity,
    });
  }

  return rows.sort(
    (a, b) =>
      (a.expiryDate || '9999-12-31').localeCompare(
        b.expiryDate || '9999-12-31'
      ) || a.batch.localeCompare(b.batch)
  );
}
