import { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { StockQueue } from 'models/inventory/stockQueue';
import { ValuationMethod } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import { safeParseFloat, safeParseInt } from 'utils/index';
import type {
  ComputedStockLedgerEntry,
  RawStockLedgerEntry,
  SerialNumberStatus,
  StockBalanceEntry,
} from './types';
import type { QueryFilter } from 'utils/db/types';
import type { StockTransfer } from 'models/inventory/StockTransfer';

type Item = string;
type Location = string;
type Batch = string;

export async function getRawStockLedgerEntries(
  fyo: Fyo,
  filters: QueryFilter = {}
) {
  const fieldnames = [
    'name',
    'date',
    'item',
    'batch',
    'serialNumber',
    'rate',
    'quantity',
    'location',
    'referenceName',
    'referenceType',
  ];

  return (await fyo.db.getAllRaw(ModelNameEnum.StockLedgerEntry, {
    fields: fieldnames,
    filters,
    orderBy: ['date', 'created', 'name'],
    order: 'asc',
  })) as RawStockLedgerEntry[];
}

type Queues = Record<Item, Record<Location, Record<Batch, StockQueue>>>;

function getQueue(
  queues: Queues,
  item: Item,
  location: Location,
  batch: Batch
) {
  queues[item] ??= {};
  queues[item][location] ??= {};
  queues[item][location][batch] ??= new StockQueue();
  return queues[item][location][batch];
}

/** Of these items, the ones that carry stock. */
export async function getTrackedItems(fyo: Fyo, items: string[]) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.Item, {
    fields: ['name'],
    filters: { name: ['in', items], trackItem: true },
  });
  return new Set(rows.map(({ name }) => String(name)));
}

/** Rows that move stock. Services and the like carry no stock value. */
export async function getStockRows(stockTransfer: StockTransfer) {
  const rows = (stockTransfer.items ?? []).filter(({ item }) => item);
  const tracked = await getTrackedItems(
    stockTransfer.fyo,
    rows.map(({ item }) => item!)
  );
  return rows.filter(({ item }) => tracked.has(item!));
}

/** FIFO cost of the goods in a shipment that is about to be posted. */
export async function getShipmentCOGSAmountFromSLEs(
  stockTransfer: StockTransfer
) {
  const fyo = stockTransfer.fyo;
  const date = stockTransfer.date ?? new Date();
  const items = await getStockRows(stockTransfer);
  const itemNames = Array.from(new Set(items.map((i) => i.item))) as string[];

  const rawSles = await getRawStockLedgerEntries(fyo, {
    item: ['in', itemNames],
    date: ['<=', date.toISOString()],
  });

  const queues: Queues = {};
  for (const sle of rawSles) {
    const queue = getQueue(queues, sle.item, sle.location, sle.batch ?? '-');
    if (sle.quantity > 0) {
      queue.inward(fyo.pesa(sle.rate).float, sle.quantity);
    } else {
      queue.outward(-sle.quantity);
    }
  }

  let total = fyo.pesa(0);
  for (const item of items) {
    const quantity = item.quantity ?? 0;
    const queue = getQueue(
      queues,
      item.item!,
      item.location ?? '-',
      item.batch ?? '-'
    );
    const rate = queue.outward(quantity) ?? item.rate?.float ?? 0;
    total = total.add(rate * quantity);
  }

  return total;
}

/**
 * What `quantity` of an item now lying at a location cost, per unit (first
 * in, first out). Undefined when there is no stock to take it from.
 */
export async function getStockCost(
  fyo: Fyo,
  {
    item,
    location,
    batch,
    quantity,
    date,
  }: {
    item: string;
    location: string;
    batch?: string | null;
    quantity: number;
    date?: Date;
  }
): Promise<Money | undefined> {
  const queue = new StockQueue();
  const sles = await getRawStockLedgerEntries(fyo, {
    item,
    location,
    date: ['<=', (date ?? new Date()).toISOString()],
  });
  for (const sle of sles) {
    if ((sle.batch ?? '') !== (batch ?? '')) {
      continue;
    }
    if (sle.quantity > 0) {
      queue.inward(fyo.pesa(sle.rate).float, sle.quantity);
    } else {
      queue.outward(-sle.quantity);
    }
  }
  const rate =
    quantity > 0 && queue.quantity >= quantity ? queue.outward(quantity) : null;
  return rate === null ? undefined : fyo.pesa(rate);
}

export const getReturnCostKey = (item?: string, batch?: string | null) =>
  `${item ?? ''}\u0000${batch ?? ''}`;

/**
 * What the goods in a shipment had cost, per unit, by item and batch. Goods
 * a customer sends back come in at that cost, not at the selling price.
 */
export async function getShippedCosts(fyo: Fyo, shipment: string) {
  const own = await getRawStockLedgerEntries(fyo, {
    referenceType: ModelNameEnum.Shipment,
    referenceName: shipment,
  });
  const costs = new Map<string, number>();
  if (!own.length) {
    return costs;
  }

  const rawSles = await getRawStockLedgerEntries(fyo, {
    item: ['in', [...new Set(own.map(({ item }) => item))]],
    date: ['<=', own[0].date],
  });
  const queues: Queues = {};
  const totals = new Map<string, { quantity: number; value: number }>();
  for (const sle of rawSles) {
    const queue = getQueue(queues, sle.item, sle.location, sle.batch ?? '-');
    const rate = fyo.pesa(sle.rate).float;
    if (sle.quantity > 0) {
      queue.inward(rate, sle.quantity);
      continue;
    }
    const quantity = -sle.quantity;
    const cost = queue.outward(quantity) ?? rate;
    if (
      sle.referenceName === shipment &&
      sle.referenceType === ModelNameEnum.Shipment
    ) {
      const key = getReturnCostKey(sle.item, sle.batch);
      const total = totals.get(key) ?? { quantity: 0, value: 0 };
      total.quantity += quantity;
      total.value += cost * quantity;
      totals.set(key, total);
    }
  }
  for (const [key, { quantity, value }] of totals) {
    costs.set(key, value / quantity);
  }
  return costs;
}

export function getStockLedgerEntries(
  rawSLEs: RawStockLedgerEntry[],
  valuationMethod: ValuationMethod
): ComputedStockLedgerEntry[] {
  const computedSLEs: ComputedStockLedgerEntry[] = [];
  const stockQueues: Record<
    Item,
    Record<Location, Record<Batch, StockQueue>>
  > = {};

  for (const sle of rawSLEs) {
    const name = safeParseInt(sle.name);
    const date = new Date(sle.date);
    const rate = safeParseFloat(sle.rate);
    const { item, location, quantity, referenceName, referenceType } = sle;
    const batch = sle.batch ?? '';
    const serialNumber = sle.serialNumber ?? '';

    if (quantity === 0) {
      continue;
    }

    stockQueues[item] ??= {};
    stockQueues[item][location] ??= {};
    stockQueues[item][location][batch] ??= new StockQueue();

    const q = stockQueues[item][location][batch];
    const initialValue = q.value;

    let incomingRate: number | null;
    if (quantity > 0) {
      incomingRate = q.inward(rate, quantity);
    } else {
      incomingRate = q.outward(-quantity);
    }

    if (incomingRate === null) {
      continue;
    }

    const balanceQuantity = q.quantity;
    let valuationRate = q.fifo;
    if (valuationMethod === ValuationMethod.MovingAverage) {
      valuationRate = q.movingAverage;
    }

    const balanceValue = q.value;
    const valueChange = balanceValue - initialValue;

    const csle: ComputedStockLedgerEntry = {
      name,
      date,

      item,
      location,
      batch,
      serialNumber,

      quantity,
      balanceQuantity,

      incomingRate,
      valuationRate,

      balanceValue,
      valueChange,

      referenceName,
      referenceType,
    };

    computedSLEs.push(csle);
  }

  return computedSLEs;
}

/**
 * Report date filters as millisecond bounds. A date-only filter covers the
 * whole local day: `fromDate` starts at local midnight and `toDate` runs to
 * the next local midnight (exclusive). Date.parse would read 'YYYY-MM-DD' as
 * UTC midnight, which drops later entries on the last day and, east of UTC,
 * counts early entries on the first day as opening stock.
 */
export function getDateBounds(fromDate?: string, toDate?: string) {
  const isDateOnly = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
  const start = (value: string) => DateTime.fromISO(value).toMillis();
  const from = fromDate ? start(fromDate) : null;
  let toExclusive: number | null = null;
  if (toDate) {
    toExclusive = isDateOnly(toDate)
      ? DateTime.fromISO(toDate).plus({ days: 1 }).toMillis()
      : start(toDate) + 1;
  }
  return { from, toExclusive };
}

export function getStockBalanceEntries(
  computedSLEs: ComputedStockLedgerEntry[],
  filters: {
    item?: string;
    location?: string;
    fromDate?: string;
    toDate?: string;
    batch?: string;
  },
  showSerialNumbers = false,
  serialNumberFilter: SerialNumberStatus = 'All'
): StockBalanceEntry[] {
  const sbeMap: Record<
    Item,
    Record<Location, Record<Batch, Record<string, StockBalanceEntry>>>
  > = {};

  const { from: fromDate, toExclusive } = getDateBounds(
    filters.fromDate,
    filters.toDate
  );

  for (const sle of computedSLEs) {
    if (filters.item && sle.item !== filters.item) {
      continue;
    }

    if (filters.location && sle.location !== filters.location) {
      continue;
    }

    if (filters.batch && sle.batch !== filters.batch) {
      continue;
    }

    if (
      showSerialNumbers &&
      (!sle.serialNumber || sle.serialNumber.trim() === '')
    ) {
      continue;
    }

    const batch = sle.batch || '';
    const serialNumber = showSerialNumbers ? sle.serialNumber : '';

    sbeMap[sle.item] ??= {};
    sbeMap[sle.item][sle.location] ??= {};
    sbeMap[sle.item][sle.location][batch] ??= {};
    sbeMap[sle.item][sle.location][batch][serialNumber] ??= getSBE(
      sle.item,
      sle.location,
      batch,
      serialNumber
    );
    const date = sle.date.valueOf();

    if (fromDate && date < fromDate) {
      const sbe = sbeMap[sle.item][sle.location][batch][serialNumber];
      updateOpeningBalances(sbe, sle);
      continue;
    }

    if (toExclusive && date >= toExclusive) {
      continue;
    }

    const sbe = sbeMap[sle.item][sle.location][batch][serialNumber];
    updateCurrentBalances(sbe, sle);
  }

  let entries = Object.values(sbeMap)
    .map((sbeBatched) =>
      Object.values(sbeBatched).map((sbes) =>
        Object.values(sbes).map((sbeWithSN) => Object.values(sbeWithSN))
      )
    )
    .flat(3);

  // Filter by serial number status
  if (serialNumberFilter === 'In stock') {
    entries = entries.filter((entry) => entry.balanceQuantity > 0);
  } else if (serialNumberFilter === 'Out stock') {
    entries = entries.filter((entry) => entry.balanceQuantity <= 0);
  }

  return entries;
}

function getSBE(
  item: string,
  location: string,
  batch: string,
  serialNumber: string
): StockBalanceEntry {
  return {
    name: 0,

    item,
    location,
    batch,
    serialNumber,

    balanceQuantity: 0,
    balanceValue: 0,

    openingQuantity: 0,
    openingValue: 0,

    incomingQuantity: 0,
    incomingValue: 0,

    outgoingQuantity: 0,
    outgoingValue: 0,

    valuationRate: 0,
  };
}

function updateOpeningBalances(
  sbe: StockBalanceEntry,
  sle: ComputedStockLedgerEntry
) {
  sbe.openingQuantity += sle.quantity;
  sbe.openingValue += sle.valueChange;

  sbe.balanceQuantity += sle.quantity;
  sbe.balanceValue += sle.valueChange;
}

function updateCurrentBalances(
  sbe: StockBalanceEntry,
  sle: ComputedStockLedgerEntry
) {
  sbe.balanceQuantity += sle.quantity;
  sbe.balanceValue += sle.valueChange;

  if (sle.quantity > 0) {
    sbe.incomingQuantity += sle.quantity;
    sbe.incomingValue += sle.valueChange;
  } else {
    sbe.outgoingQuantity -= sle.quantity;
    sbe.outgoingValue -= sle.valueChange;
  }

  sbe.valuationRate = sle.valuationRate;
}
