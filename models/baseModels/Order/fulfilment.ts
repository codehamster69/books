import type { Fyo } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import type { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';

/** How far one order line has got. Quantities are in the item's base unit. */
export interface OrderLine {
  orderItem: string;
  item: string;
  ordered: number;
  delivered: number;
  billed: number;
  /** Items that do not track stock (services) need no delivery. */
  trackItem: boolean;
}

interface OrderLike {
  fyo: Fyo;
  schemaName: string;
  name?: string;
  items?: { name?: string; item?: string; quantity?: number }[];
}

const linkedSchemas: Record<
  string,
  { bill: ModelNameEnum; delivery: ModelNameEnum }
> = {
  [ModelNameEnum.SalesOrder]: {
    bill: ModelNameEnum.SalesInvoice,
    delivery: ModelNameEnum.Shipment,
  },
  [ModelNameEnum.PurchaseOrder]: {
    bill: ModelNameEnum.PurchaseInvoice,
    delivery: ModelNameEnum.PurchaseReceipt,
  },
};

/** The order a bill, shipment or receipt can point back to. */
export const orderSchemaFor: Record<string, ModelNameEnum> = {
  [ModelNameEnum.SalesInvoice]: ModelNameEnum.SalesOrder,
  [ModelNameEnum.Shipment]: ModelNameEnum.SalesOrder,
  [ModelNameEnum.PurchaseInvoice]: ModelNameEnum.PurchaseOrder,
  [ModelNameEnum.PurchaseReceipt]: ModelNameEnum.PurchaseOrder,
};

/**
 * Quantity per order row on the posted documents of one kind, skipping the
 * document `exclude` (the one being validated). Returns count with a
 * negative quantity, so goods sent back reopen the line.
 */
async function sumByOrderItem(
  fyo: Fyo,
  schemaName: ModelNameEnum,
  order: string,
  exclude?: string
) {
  const parents = (
    (await fyo.db.getAllRaw(schemaName, {
      fields: ['name'],
      filters: { order, submitted: true, cancelled: false },
    })) as { name: string }[]
  )
    .map(({ name }) => name)
    .filter((name) => name !== exclude);

  const sums = new Map<string, number>();
  if (!parents.length) {
    return sums;
  }

  const rows = (await fyo.db.getAllRaw(`${schemaName}Item`, {
    fields: ['orderItem', 'quantity'],
    filters: { parent: ['in', parents] },
  })) as { orderItem: string | null; quantity: number }[];

  for (const { orderItem, quantity } of rows) {
    if (orderItem) {
      sums.set(orderItem, (sums.get(orderItem) ?? 0) + Number(quantity));
    }
  }
  return sums;
}

export async function getOrderFulfilment(
  fyo: Fyo,
  order: OrderLike,
  exclude?: string
): Promise<OrderLine[]> {
  const schemas = linkedSchemas[order.schemaName];
  if (!schemas || !order.name) {
    return [];
  }

  const [billed, delivered] = await Promise.all([
    sumByOrderItem(fyo, schemas.bill, order.name, exclude),
    sumByOrderItem(fyo, schemas.delivery, order.name, exclude),
  ]);

  const lines: OrderLine[] = [];
  for (const row of order.items ?? []) {
    if (!row.name || !row.item) {
      continue;
    }
    const ordered = row.quantity ?? 0;
    const trackItem = !!(await fyo.getValue(
      ModelNameEnum.Item,
      row.item,
      'trackItem'
    ));
    lines.push({
      orderItem: row.name,
      item: row.item,
      ordered,
      billed: round(billed.get(row.name) ?? 0),
      delivered: trackItem ? round(delivered.get(row.name) ?? 0) : ordered,
      trackItem,
    });
  }
  return lines;
}

/** Names of live (draft or posted) documents made against an order. */
export async function getLinkedOrderDocuments(fyo: Fyo, order: OrderLike) {
  const schemas = linkedSchemas[order.schemaName];
  if (!schemas || !order.name) {
    return [];
  }

  const names: string[] = [];
  for (const schemaName of [schemas.bill, schemas.delivery]) {
    const rows = (await fyo.db.getAllRaw(schemaName, {
      fields: ['name'],
      filters: { order: order.name, cancelled: false },
    })) as { name: string }[];
    names.push(...rows.map(({ name }) => name));
  }
  return names;
}

// Quantities are floats; keep sums from picking up binary noise.
const round = (value: number) => Math.round(value * 1e6) / 1e6;

interface LinkedDoc {
  fyo: Fyo;
  schemaName: string;
  name?: string;
  order?: string;
  returnAgainst?: string;
  items?: {
    idx?: number;
    item?: string;
    quantity?: number;
    orderItem?: string;
  }[];
}

/**
 * A bill, shipment or receipt made against an order may not take any line
 * past the ordered quantity, and the order must still be live. Returns are
 * not checked: they only ever reduce what has been fulfilled.
 */
export async function validateAgainstOrder(doc: LinkedDoc) {
  const orderSchema = orderSchemaFor[doc.schemaName];
  if (!doc.order || !orderSchema || doc.returnAgainst) {
    return;
  }

  const order = await doc.fyo.doc.getDoc(orderSchema, doc.order);
  if (!order.isSubmitted || order.isCancelled) {
    throw new ValidationError(
      doc.fyo.t`Order ${doc.order} is not submitted or has been cancelled`
    );
  }

  const isBill =
    doc.schemaName === ModelNameEnum.SalesInvoice ||
    doc.schemaName === ModelNameEnum.PurchaseInvoice;
  const lines = await getOrderFulfilment(
    doc.fyo,
    order as unknown as OrderLike,
    doc.name
  );

  const thisDoc = new Map<string, number>();
  for (const row of doc.items ?? []) {
    if (!row.orderItem) {
      continue;
    }
    const line = lines.find((l) => l.orderItem === row.orderItem);
    if (!line || line.item !== row.item) {
      throw new ValidationError(
        doc.fyo.t`Row ${(row.idx ?? 0) + 1} does not match a line of order ${
          doc.order
        }`
      );
    }
    thisDoc.set(
      row.orderItem,
      (thisDoc.get(row.orderItem) ?? 0) + (row.quantity ?? 0)
    );
  }

  for (const [orderItem, quantity] of thisDoc) {
    const line = lines.find((l) => l.orderItem === orderItem)!;
    const done = isBill ? line.billed : line.delivered;
    if (!isBill && !line.trackItem) {
      continue;
    }
    const left = round(line.ordered - done);
    if (round(quantity) > left) {
      throw new ValidationError(
        isBill
          ? doc.fyo
              .t`${line.item}: only ${left} of ${line.ordered} on order ${doc.order} is left to bill`
          : doc.fyo
              .t`${line.item}: only ${left} of ${line.ordered} on order ${doc.order} is left to deliver`
      );
    }
  }
}

/**
 * Goods can be sent against the order itself, before or after it is billed,
 * so the order's bills have to show what is still to be sent. Brings "stock
 * not transferred" on the bills in line with what was billed but not yet
 * delivered on each order line: goods go to the oldest bill first, and come
 * back from the newest.
 */
export async function updateUndeliveredOnBills(
  fyo: Fyo,
  billSchema: string,
  orderName: string
) {
  const orderSchema = orderSchemaFor[billSchema];
  const order = await fyo.doc.getDoc(orderSchema, orderName);
  const lines = await getOrderFulfilment(fyo, order as unknown as OrderLike);
  const names = (await fyo.db.getAllRaw(billSchema, {
    fields: ['name', 'returnAgainst'],
    filters: { order: orderName, submitted: true, cancelled: false },
    orderBy: ['date', 'created'],
    order: 'asc',
  })) as { name: string; returnAgainst: string | null }[];
  const bills: Invoice[] = [];
  for (const { name, returnAgainst } of names) {
    if (!returnAgainst) {
      bills.push((await fyo.doc.getDoc(billSchema, name)) as Invoice);
    }
  }

  const rows = bills.flatMap((bill) =>
    (bill.items ?? []).map((row) => ({
      bill,
      row,
      was: row.stockNotTransferred ?? 0,
      left: row.stockNotTransferred ?? 0,
    }))
  );
  for (const line of lines.filter((l) => l.trackItem)) {
    const own = rows.filter(({ row }) => row.orderItem === line.orderItem);
    const left = own.reduce((sum, r) => sum + r.left, 0);
    let change = round(Math.max(line.billed - line.delivered, 0) - left);
    for (const entry of change < 0 ? own : [...own].reverse()) {
      const next = Math.min(
        Math.max(entry.left + change, 0),
        entry.row.quantity ?? 0
      );
      change = round(change - (next - entry.left));
      entry.left = round(next);
    }
  }

  for (const bill of bills) {
    const own = rows.filter((r) => r.bill === bill);
    if (own.some((r) => r.left !== r.was)) {
      await bill.updateVoucherState(
        { stockNotTransferred: own.reduce((sum, r) => sum + r.left, 0) },
        own.map((r) => ({ name: r.row.name!, stockNotTransferred: r.left }))
      );
    }
  }
}

export interface PendingOrderLine extends OrderLine {
  order: string;
  party: string;
  date: string;
  deliveryDate: string;
}

/**
 * Lines of posted, uncancelled orders that still have something left to
 * deliver or bill, oldest order first.
 */
export async function getPendingOrderLines(
  fyo: Fyo,
  schemaName: ModelNameEnum.SalesOrder | ModelNameEnum.PurchaseOrder,
  party?: string
): Promise<PendingOrderLine[]> {
  const orders = (await fyo.db.getAllRaw(schemaName, {
    fields: ['name'],
    filters: {
      submitted: true,
      cancelled: false,
      ...(party ? { party } : {}),
    },
    orderBy: ['date', 'name'],
    order: 'asc',
  })) as { name: string }[];

  const isoDate = (value: unknown) =>
    value instanceof Date ? DateTime.fromJSDate(value).toISODate() ?? '' : '';
  const pending: PendingOrderLine[] = [];
  for (const { name } of orders) {
    const order = await fyo.doc.getDoc(schemaName, name);
    const lines = await getOrderFulfilment(fyo, order as unknown as OrderLike);
    for (const line of lines) {
      if (line.delivered >= line.ordered && line.billed >= line.ordered) {
        continue;
      }
      pending.push({
        ...line,
        order: name,
        party: order.party as string,
        date: isoDate(order.date),
        deliveryDate: isoDate(order.deliveryDate),
      });
    }
  }
  return pending;
}
