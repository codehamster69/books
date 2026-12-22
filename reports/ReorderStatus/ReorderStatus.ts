import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { getPendingOrderLines } from 'models/baseModels/Order/fulfilment';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { getDateBounds } from 'reports/inventory/helpers';
import {
  getSimpleColumns,
  getSimpleRow,
  roundQuantity,
  SimpleColumn,
} from 'reports/inventory/simpleRows';
import { Report } from 'reports/Report';
import { ColumnField } from 'reports/types';
import { Field } from 'schemas/types';

export interface ReorderRow {
  item: string;
  inStock: number;
  onOrder: number;
  committed: number;
  level: number;
  shortfall: number;
  suggested: number;
}

/**
 * For each stock item with a reorder level:
 *   available = in stock (today) + still to receive on purchase orders
 *               - still to deliver on sales orders
 *   shortfall = level - available, never below zero
 *   suggested order = the shortfall, but at least the reorder quantity
 */
export async function getReorderRows(fyo: Fyo): Promise<ReorderRow[]> {
  const items = (await fyo.db.getAllRaw(ModelNameEnum.Item, {
    fields: ['name', 'reorderLevel', 'reorderQuantity'],
    filters: { trackItem: true },
    orderBy: 'name',
    order: 'asc',
  })) as { name: string; reorderLevel: number; reorderQuantity: number }[];
  const withLevel = items.filter((i) => Number(i.reorderLevel) > 0);
  if (!withLevel.length) {
    return [];
  }

  const { toExclusive } = getDateBounds(undefined, DateTime.now().toISODate());
  const stock = new Map<string, number>();
  const sles = (await fyo.db.getAllRaw(ModelNameEnum.StockLedgerEntry, {
    fields: ['item', 'quantity', 'date'],
    filters: { item: ['in', withLevel.map((i) => i.name)] },
  })) as { item: string; quantity: number; date: string }[];
  for (const { item, quantity, date } of sles) {
    if (new Date(date).valueOf() < toExclusive!) {
      stock.set(item, (stock.get(item) ?? 0) + Number(quantity));
    }
  }

  const pending = async (
    schemaName: ModelNameEnum.SalesOrder | ModelNameEnum.PurchaseOrder
  ) => {
    const map = new Map<string, number>();
    for (const line of await getPendingOrderLines(fyo, schemaName)) {
      const left = Math.max(line.ordered - line.delivered, 0);
      map.set(line.item, (map.get(line.item) ?? 0) + left);
    }
    return map;
  };
  const onOrder = await pending(ModelNameEnum.PurchaseOrder);
  const committed = await pending(ModelNameEnum.SalesOrder);

  return withLevel.map(({ name, reorderLevel, reorderQuantity }) => {
    const row = {
      item: name,
      inStock: roundQuantity(stock.get(name) ?? 0),
      onOrder: roundQuantity(onOrder.get(name) ?? 0),
      committed: roundQuantity(committed.get(name) ?? 0),
      level: Number(reorderLevel),
    };
    const available = row.inStock + row.onOrder - row.committed;
    const shortfall = Math.max(roundQuantity(row.level - available), 0);
    const suggested = shortfall
      ? Math.max(shortfall, Number(reorderQuantity) || 0)
      : 0;
    return { ...row, shortfall, suggested };
  });
}

const columns: SimpleColumn[] = [
  ['item', t`Item`, 'Data'],
  ['inStock', t`In Stock`, 'Float'],
  ['onOrder', t`On Purchase Order`, 'Float'],
  ['committed', t`On Sales Order`, 'Float'],
  ['level', t`Reorder Level`, 'Float'],
  ['shortfall', t`Shortfall`, 'Float'],
  ['suggested', t`Suggested Order`, 'Float'],
];

export class ReorderStatus extends Report {
  static get title(): string {
    return t`Reorder Status`;
  }

  static reportName = 'reorder-status';
  static isInventory = true;

  onlyShortfall?: boolean;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesOrder,
      ModelNameEnum.PurchaseOrder,
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Shipment,
      ModelNameEnum.PurchaseReceipt,
      ModelNameEnum.StockMovement,
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
    fyo.doc.observer.on(`sync:${ModelNameEnum.Item}`, refresh);
  }

  setDefaultFilters() {
    this.onlyShortfall ??= true;
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Check',
        fieldname: 'onlyShortfall',
        label: t`Only Items to Reorder`,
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
      const rows = await getReorderRows(this.fyo);
      this.reportData = rows
        .filter((row) => !this.onlyShortfall || row.shortfall > 0)
        .map((row) => getSimpleRow(this.fyo, columns, { ...row }));
    } finally {
      this.loading = false;
    }
  }
}
