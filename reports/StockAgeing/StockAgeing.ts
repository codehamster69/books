import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { MovementTypeEnum, ValuationMethod } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import {
  getDateBounds,
  getRawStockLedgerEntries,
  getStockLedgerEntries,
} from 'reports/inventory/helpers';
import {
  getSimpleColumns,
  getSimpleRow,
  roundQuantity,
  SimpleColumn,
} from 'reports/inventory/simpleRows';
import { Report } from 'reports/Report';
import { ColumnField } from 'reports/types';
import { Field } from 'schemas/types';

/** Upper age in days of each bucket; the last one has no upper limit. */
const bucketLimits = [30, 60, 90, 180, Infinity];

export interface AgeingRow {
  item: string;
  quantity: number;
  value: number;
  buckets: { quantity: number; value: number }[];
}

interface Lot {
  date: Date;
  rate: number;
  quantity: number;
}

/**
 * Closing stock on `asOfDate` split by how long ago it came in. Lots are kept
 * per item, location and batch and leave in the order they arrived there,
 * the same FIFO that Stock Balance values stock by, so quantity and value
 * agree with it. A material transfer carries the original dates to the new
 * location; its value there is the rate on the transfer, as in Stock
 * Balance. Every other inward entry (purchase, receipt, manufacture, sales
 * return) starts at age zero.
 */
export async function getStockAgeing(
  fyo: Fyo,
  asOfDate: string,
  location?: string
): Promise<AgeingRow[]> {
  const { toExclusive } = getDateBounds(undefined, asOfDate);
  const entries = getStockLedgerEntries(
    await getRawStockLedgerEntries(fyo),
    ValuationMethod.FIFO
  ).filter((sle) => sle.date.valueOf() < toExclusive!);

  const transfers = new Set(
    (
      (await fyo.db.getAllRaw(ModelNameEnum.StockMovement, {
        fields: ['name'],
        filters: { movementType: MovementTypeEnum.MaterialTransfer },
      })) as { name: string }[]
    ).map(({ name }) => name)
  );

  const stocks = new Map<
    string,
    { quantity: number; value: number; lots: Lot[] }
  >();
  // Dates of lots on their way from one location to another.
  const moving = new Map<string, Lot[]>();

  for (const sle of entries) {
    const key = JSON.stringify([sle.item, sle.location, sle.batch]);
    const stock = stocks.get(key) ?? { quantity: 0, value: 0, lots: [] };
    stocks.set(key, stock);
    stock.quantity += sle.quantity;
    stock.value += sle.valueChange;

    const isTransfer =
      sle.referenceType === ModelNameEnum.StockMovement &&
      transfers.has(sle.referenceName);
    const moveKey = JSON.stringify([sle.referenceName, sle.item, sle.batch]);
    const carried = (isTransfer && moving.get(moveKey)) || [];
    if (isTransfer) {
      moving.set(moveKey, carried);
    }

    if (sle.quantity > 0) {
      let left = sle.quantity;
      while (left > 0 && carried.length) {
        const quantity = Math.min(left, carried[0].quantity);
        stock.lots.push({
          date: carried[0].date,
          rate: sle.incomingRate,
          quantity,
        });
        carried[0].quantity = roundQuantity(carried[0].quantity - quantity);
        left = roundQuantity(left - quantity);
        if (carried[0].quantity <= 0) {
          carried.shift();
        }
      }
      if (left > 0) {
        stock.lots.push({
          date: sle.date,
          rate: sle.incomingRate,
          quantity: left,
        });
      }
    } else {
      let left = -sle.quantity;
      while (left > 0 && stock.lots.length) {
        const lot = stock.lots[0];
        const quantity = Math.min(left, lot.quantity);
        if (isTransfer) {
          carried.push({ date: lot.date, rate: lot.rate, quantity });
        }
        lot.quantity = roundQuantity(lot.quantity - quantity);
        left = roundQuantity(left - quantity);
        if (lot.quantity <= 0) {
          stock.lots.shift();
        }
      }
    }
  }

  const asOf = DateTime.fromISO(asOfDate).startOf('day');
  const rows = new Map<string, AgeingRow>();
  for (const [key, stock] of stocks) {
    const [item, lotLocation] = JSON.parse(key) as string[];
    if (location && lotLocation !== location) {
      continue;
    }
    if (roundQuantity(stock.quantity) <= 0) {
      continue;
    }

    const row = rows.get(item) ?? {
      item,
      quantity: 0,
      value: 0,
      buckets: bucketLimits.map(() => ({ quantity: 0, value: 0 })),
    };
    rows.set(item, row);
    row.quantity += stock.quantity;
    row.value += stock.value;

    for (const lot of stock.lots) {
      const age = asOf.diff(
        DateTime.fromJSDate(lot.date).startOf('day'),
        'days'
      ).days;
      const bucket =
        row.buckets[bucketLimits.findIndex((limit) => age <= limit)];
      bucket.quantity += lot.quantity;
      bucket.value += lot.quantity * lot.rate;
    }
  }

  return [...rows.values()].sort((a, b) => a.item.localeCompare(b.item));
}

const bucketLabels = [
  t`0-30 Days`,
  t`31-60 Days`,
  t`61-90 Days`,
  t`91-180 Days`,
  t`Over 180 Days`,
];

const columns: SimpleColumn[] = [
  ['item', t`Item`, 'Data'],
  ['quantity', t`Quantity`, 'Float'],
  ['value', t`Value`, 'Currency'],
  ...bucketLabels.flatMap((label, i): SimpleColumn[] => [
    [`quantity${i}`, t`${label} Qty.`, 'Float'],
    [`value${i}`, t`${label} Value`, 'Currency'],
  ]),
];

export class StockAgeing extends Report {
  static get title(): string {
    return t`Stock Ageing`;
  }

  static reportName = 'stock-ageing';
  static isInventory = true;

  asOfDate?: string;
  location?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Shipment,
      ModelNameEnum.PurchaseReceipt,
      ModelNameEnum.StockMovement,
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    this.asOfDate ??= DateTime.now().toISODate();
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'asOfDate',
        label: t`As of Date`,
        placeholder: t`As of Date`,
        required: true,
      },
      {
        fieldtype: 'Link',
        target: 'Location',
        fieldname: 'location',
        label: t`Location`,
        placeholder: t`Location`,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    return getSimpleColumns(columns);
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const rows = await getStockAgeing(
        this.fyo,
        this.asOfDate!,
        this.location
      );
      const toValues = (row: AgeingRow) => ({
        item: row.item,
        quantity: roundQuantity(row.quantity),
        value: row.value,
        ...Object.fromEntries(
          row.buckets.flatMap((b, i) => [
            [`quantity${i}`, roundQuantity(b.quantity)],
            [`value${i}`, b.value],
          ])
        ),
      });
      this.reportData = rows.map((row) =>
        getSimpleRow(this.fyo, columns, toValues(row))
      );
      if (!rows.length) {
        return;
      }

      // Values add up across items; quantities are in different units.
      const total: Record<string, number | string> = { item: t`Total` };
      for (const row of rows.map(toValues)) {
        for (const [key, value] of Object.entries(row)) {
          if (key.startsWith('value')) {
            total[key] = Number(total[key] ?? 0) + Number(value);
          }
        }
      }
      this.reportData.push(getSimpleRow(this.fyo, columns, total, true));
    } finally {
      this.loading = false;
    }
  }
}
