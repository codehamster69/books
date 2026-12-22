import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ValuationMethod } from 'models/inventory/types';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import getCommonExportActions from 'reports/commonExporter';
import { GSTR1 } from 'reports/GoodsAndServiceTax/GSTR1';
import { allocate } from 'reports/GoodsAndServiceTax/gstr1Json';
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

export interface ItemProfitRow {
  item: string;
  trackItem: boolean;
  quantity: number;
  sales: Money;
  /** Quantity billed with no delivery to take a cost from. */
  notDelivered: number;
  /** Quantity with a known cost, and its share of sales. */
  costedQuantity: number;
  costedSales: Money;
  cost: Money;
}

interface Line {
  quantity: number;
  sales: Money;
  costedQuantity: number;
  cost: Money;
}

/** What is left unbilled of one item on one shipment. */
interface Delivery {
  name: string;
  backReference?: string;
  order?: string;
  items: Map<string, { quantity: number; cost: Money }>;
}

/** Sales value per item, excluding GST, after both discounts (as GSTR-1). */
function getLines(fyo: Fyo, invoice: Invoice) {
  const rows = (invoice.items ?? []).filter((row) => row.item);
  let amounts = rows.map((row) => invoice.getItemTaxableAmount(row));
  if (!invoice.discountAfterTax) {
    const discount = invoice.getInvoiceDiscountAmount();
    const shares = allocate(
      invoice.isReturn ? discount.abs().neg() : discount,
      amounts
    );
    amounts = amounts.map((amount, i) => amount.sub(shares[i]));
  }

  const lines = new Map<string, Line>();
  rows.forEach((row, i) => {
    const line = lines.get(row.item!) ?? {
      quantity: 0,
      sales: fyo.pesa(0),
      costedQuantity: 0,
      cost: fyo.pesa(0),
    };
    line.quantity += Math.abs(row.quantity ?? 0);
    line.sales = line.sales.add(
      amounts[i].abs().mul(invoice.exchangeRate ?? 1)
    );
    lines.set(row.item!, line);
  });
  return lines;
}

async function getDeliveries(fyo: Fyo) {
  const shipments = (await fyo.db.getAllRaw(ModelNameEnum.Shipment, {
    fields: ['name', 'backReference', 'order', 'returnAgainst'],
    filters: { submitted: true, cancelled: false },
    orderBy: ['date', 'name'],
    order: 'asc',
  })) as (Omit<Delivery, 'items'> & { returnAgainst?: string })[];

  const deliveries = new Map<string, Delivery>();
  for (const { returnAgainst, ...shipment } of shipments) {
    if (!returnAgainst) {
      deliveries.set(shipment.name, { ...shipment, items: new Map() });
    }
  }

  const entries = getStockLedgerEntries(
    await getRawStockLedgerEntries(fyo),
    ValuationMethod.FIFO
  );
  for (const sle of entries) {
    if (sle.referenceType !== ModelNameEnum.Shipment) {
      continue;
    }
    const items = deliveries.get(sle.referenceName)?.items;
    if (!items) {
      continue;
    }
    const sent = items.get(sle.item) ?? { quantity: 0, cost: fyo.pesa(0) };
    sent.quantity -= sle.quantity;
    sent.cost = sent.cost.sub(fyo.pesa(sle.valueChange));
    items.set(sle.item, sent);
  }
  return [...deliveries.values()];
}

/** Move cost from the deliveries to an invoice line, up to its quantity. */
function takeCost(line: Line, item: string, deliveries: Delivery[]) {
  for (const delivery of deliveries) {
    const sent = delivery.items.get(item);
    const wanted = roundQuantity(line.quantity - line.costedQuantity);
    if (!sent || sent.quantity <= 0 || wanted <= 0) {
      continue;
    }
    const quantity = Math.min(wanted, sent.quantity);
    const cost =
      quantity === sent.quantity
        ? sent.cost
        : sent.cost.mul(quantity).div(sent.quantity);
    sent.quantity = roundQuantity(sent.quantity - quantity);
    sent.cost = sent.cost.sub(cost);
    line.costedQuantity = roundQuantity(line.costedQuantity + quantity);
    line.cost = line.cost.add(cost);
  }
}

/**
 * Profit per item on the sales invoices and credit notes dated in the period.
 *
 * Sales and cost are matched by invoice, not by date of movement: a sale
 * billed in this period takes the cost of its delivery even if the goods left
 * before or after it, and goods delivered but not billed are left out. This
 * keeps the margin of a period free of the timing of shipments. The cost is
 * the stock value the shipment took out (FIFO). A delivery belongs to an
 * invoice when one was made from the other, or else when both were made
 * against the same sales order. Quantity billed but not delivered has no cost
 * yet: it is shown apart and its sales are left out of profit and margin.
 *
 * A credit note counts in its own period and gives back the cost at the rate
 * of the original sale. The stock ledger value of a return shipment is not
 * used: older ones were entered at the selling rate.
 */
export async function getItemProfit(
  fyo: Fyo,
  fromDate?: string,
  toDate?: string
): Promise<ItemProfitRow[]> {
  const loader = new GSTR1(fyo);
  // The loader needs a bound, so an open end is a far one.
  loader.toDate = toDate ?? '9999-12-30';
  // All invoices up to the end of the period: earlier ones use up deliveries.
  const invoices = (await loader.loadInvoiceDocs()).sort(
    (a, b) =>
      a.date!.valueOf() - b.date!.valueOf() || a.name!.localeCompare(b.name!)
  );

  const tracked = new Set(
    (
      (await fyo.db.getAllRaw(ModelNameEnum.Item, {
        fields: ['name'],
        filters: { trackItem: true },
      })) as { name: string }[]
    ).map(({ name }) => name)
  );
  const deliveries = await getDeliveries(fyo);
  const billed = new Map<string, Map<string, Line>>();
  const sales = invoices.filter((invoice) => !invoice.isReturn);
  for (const invoice of sales) {
    billed.set(invoice.name!, getLines(fyo, invoice));
  }

  // Direct links first, so an order's invoice cannot take another's goods.
  for (const byOrder of [false, true]) {
    for (const invoice of sales) {
      const matches = deliveries.filter((d) =>
        byOrder
          ? !!invoice.order && d.order === invoice.order && !d.backReference
          : d.backReference === invoice.name || d.name === invoice.backReference
      );
      for (const [item, line] of billed.get(invoice.name!)!) {
        takeCost(line, item, matches);
      }
    }
  }

  const { from } = getDateBounds(fromDate, toDate);
  const rows = new Map<string, ItemProfitRow>();
  const add = (item: string, line: Line, sign: 1 | -1) => {
    const row = rows.get(item) ?? {
      item,
      trackItem: tracked.has(item),
      quantity: 0,
      sales: fyo.pesa(0),
      notDelivered: 0,
      costedQuantity: 0,
      costedSales: fyo.pesa(0),
      cost: fyo.pesa(0),
    };
    const signed = (value: Money) =>
      sign === 1 ? value : fyo.pesa(0).sub(value);
    row.quantity = roundQuantity(row.quantity + sign * line.quantity);
    row.sales = row.sales.add(signed(line.sales));
    if (row.trackItem) {
      row.costedQuantity = roundQuantity(
        row.costedQuantity + sign * line.costedQuantity
      );
      row.notDelivered = roundQuantity(
        row.notDelivered + sign * (line.quantity - line.costedQuantity)
      );
      row.cost = row.cost.add(signed(line.cost));
      const costedSales =
        line.costedQuantity === line.quantity
          ? line.sales
          : line.sales.mul(line.costedQuantity).div(line.quantity || 1);
      row.costedSales = row.costedSales.add(signed(costedSales));
    }
    rows.set(item, row);
  };

  for (const invoice of invoices) {
    if (from && invoice.date!.valueOf() < from) {
      continue;
    }

    if (!invoice.isReturn) {
      for (const [item, line] of billed.get(invoice.name!)!) {
        add(item, line, 1);
      }
      continue;
    }

    const original = billed.get(invoice.returnAgainst!);
    for (const [item, line] of getLines(fyo, invoice)) {
      const sold = original?.get(item);
      if (sold?.costedQuantity) {
        line.costedQuantity = roundQuantity(
          (line.quantity * sold.costedQuantity) / sold.quantity
        );
        line.cost = sold.cost.mul(line.costedQuantity).div(sold.costedQuantity);
      }
      add(item, line, -1);
    }
  }

  return [...rows.values()].sort((a, b) => a.item.localeCompare(b.item));
}

const columns: SimpleColumn[] = [
  ['item', t`Item`, 'Data'],
  ['quantity', t`Qty. Sold`, 'Float'],
  ['sales', t`Net Sales`, 'Currency'],
  ['notDelivered', t`Qty. Not Delivered`, 'Float'],
  ['cost', t`Cost of Goods Sold`, 'Currency'],
  ['profit', t`Gross Profit`, 'Currency'],
  ['margin', t`Margin %`, 'Float'],
];

const getMargin = (profit: Money, sales: Money) =>
  sales.isZero()
    ? null
    : Math.round((profit.float / sales.float) * 10000) / 100;

export class ItemProfit extends Report {
  static get title(): string {
    return t`Item-wise Profit`;
  }

  static reportName = 'item-profit';
  static isInventory = true;

  fromDate?: string;
  toDate?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.Shipment,
      ModelNameEnum.PurchaseReceipt,
      ModelNameEnum.StockMovement,
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    if (!this.toDate) {
      this.toDate = DateTime.now().toISODate();
      this.fromDate ??= DateTime.now().startOf('month').toISODate();
    }
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'fromDate',
        label: t`From Date`,
        placeholder: t`From Date`,
      },
      {
        fieldtype: 'Date',
        fieldname: 'toDate',
        label: t`To Date`,
        placeholder: t`To Date`,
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
      const rows = await getItemProfit(this.fyo, this.fromDate, this.toDate);
      let sales = this.fyo.pesa(0);
      let costedSales = this.fyo.pesa(0);
      let cost = this.fyo.pesa(0);
      this.reportData = rows.map((row) => {
        const known = row.trackItem && (!!row.costedQuantity || !row.quantity);
        const profit = row.costedSales.sub(row.cost);
        sales = sales.add(row.sales);
        if (known) {
          costedSales = costedSales.add(row.costedSales);
          cost = cost.add(row.cost);
        }
        return getSimpleRow(this.fyo, columns, {
          item: row.item,
          quantity: row.quantity,
          sales: row.sales.float,
          notDelivered: row.trackItem ? row.notDelivered : null,
          cost: known ? row.cost.float : null,
          profit: known ? profit.float : null,
          margin: known ? getMargin(profit, row.costedSales) : null,
        });
      });
      if (!rows.length) {
        return;
      }

      const profit = costedSales.sub(cost);
      this.reportData.push(
        getSimpleRow(
          this.fyo,
          columns,
          {
            item: t`Total`,
            sales: sales.float,
            cost: cost.float,
            profit: profit.float,
            margin: getMargin(profit, costedSales),
          },
          true
        )
      );
    } finally {
      this.loading = false;
    }
  }
}
