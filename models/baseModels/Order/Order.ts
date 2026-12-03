import { Fyo, t } from 'fyo';
import { DocValueMap } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import { Action, FiltersMap, ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import type { StockTransfer } from 'models/inventory/StockTransfer';
import { ModelNameEnum } from 'models/types';
import { getDocStatusListColumn } from '../../helpers';
import type { Defaults } from '../Defaults/Defaults';
import { Invoice } from '../Invoice/Invoice';
import { InvoiceItem } from '../InvoiceItem/InvoiceItem';
import {
  getLinkedOrderDocuments,
  getOrderFulfilment,
  OrderLine,
} from './fulfilment';

/**
 * Sales and purchase orders. They share the invoice form, like quotes, but
 * never post to the ledger or move stock. What has been delivered and billed
 * against each line is worked out from the shipments, receipts and invoices
 * that point back at it (their `order` and rows' `orderItem`), so a posted
 * order itself is never changed afterwards.
 */
export abstract class Order extends Invoice {
  deliveryDate?: Date;
  quote?: string;

  abstract get billSchemaName():
    | ModelNameEnum.SalesInvoice
    | ModelNameEnum.PurchaseInvoice;
  abstract get deliverySchemaName():
    | ModelNameEnum.Shipment
    | ModelNameEnum.PurchaseReceipt;

  // Inherited methods keep the parent's async signature.
  // eslint-disable-next-line @typescript-eslint/require-await
  async getPosting() {
    return null;
  }

  async getFulfilment(): Promise<OrderLine[]> {
    return await getOrderFulfilment(this.fyo, this);
  }

  async beforeCancel(): Promise<void> {
    await super.beforeCancel();
    const linked = await getLinkedOrderDocuments(this.fyo, this);
    if (linked.length) {
      throw new ValidationError(
        this.fyo.t`Cannot cancel ${this.schema.label} ${this
          .name!} because of the following documents: ${linked.join(', ')}`
      );
    }
  }

  _headerValues(): DocValueMap {
    return {
      party: this.party,
      order: this.name,
      date: new Date().toISOString(),
      priceList: this.priceList,
      currency: this.currency,
      exchangeRate: this.exchangeRate,
      setDiscountAmount: this.setDiscountAmount,
      discountAmount: this.discountAmount,
      discountPercent: this.discountPercent,
      discountAfterTax: this.discountAfterTax,
    };
  }

  /** An invoice for whatever has not been billed yet, or null if nothing is left. */
  async getInvoice(): Promise<Invoice | null> {
    if (!this.isSubmitted) {
      return null;
    }

    const defaults = (this.fyo.singles.Defaults ?? {}) as Partial<Defaults>;
    const isSales = this.isSales;
    const invoice = this.fyo.doc.getNewDoc(this.billSchemaName, {
      ...this._headerValues(),
      ...(this.quote ? { quote: this.quote } : {}),
      numberSeries:
        (isSales
          ? defaults.salesInvoiceNumberSeries
          : defaults.purchaseInvoiceNumberSeries) ?? undefined,
      terms:
        (isSales
          ? defaults.salesInvoiceTerms
          : defaults.purchaseInvoiceTerms) ?? '',
    }) as Invoice;

    const pending = await this.getFulfilment();
    for (const row of this.items ?? []) {
      const line = pending.find((l) => l.orderItem === row.name);
      const quantity = line ? line.ordered - line.billed : 0;
      if (quantity <= 0) {
        continue;
      }

      await invoice.append('items', {
        ...invoiceRowValues(row),
        quantity,
        orderItem: row.name,
      });
    }

    return invoice.items?.length ? invoice : null;
  }

  /** A shipment or receipt for whatever has not been delivered yet. */
  async getStockTransfer(): Promise<StockTransfer | null> {
    if (!this.isSubmitted) {
      return null;
    }

    const defaults = (this.fyo.singles.Defaults ?? {}) as Partial<Defaults>;
    const isSales = this.isSales;
    const location =
      this.fyo.singles.InventorySettings?.defaultLocation ?? null;
    const transfer = this.fyo.doc.getNewDoc(this.deliverySchemaName, {
      party: this.party,
      order: this.name,
      date: new Date().toISOString(),
      numberSeries:
        (isSales
          ? defaults.shipmentNumberSeries
          : defaults.purchaseReceiptNumberSeries) ?? undefined,
      terms:
        (isSales ? defaults.shipmentTerms : defaults.purchaseReceiptTerms) ??
        '',
    }) as StockTransfer;

    const pending = await this.getFulfilment();
    for (const row of this.items ?? []) {
      const line = pending.find((l) => l.orderItem === row.name);
      const quantity = line ? line.ordered - line.delivered : 0;
      if (quantity <= 0 || !line?.trackItem) {
        continue;
      }

      let rate = row.rate ?? this.fyo.pesa(0);
      if (this.exchangeRate && this.exchangeRate !== 1) {
        rate = rate.mul(this.exchangeRate);
      }

      await transfer.append('items', {
        item: row.item,
        quantity,
        location,
        rate,
        description: row.description,
        hsnCode: row.hsnCode,
        orderItem: row.name,
      });
    }

    return transfer.items?.length ? transfer : null;
  }

  static filters: FiltersMap = {
    numberSeries: (doc: Doc) => ({ referenceType: doc.schemaName }),
  };

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getDocStatusListColumn(),
        'party',
        'date',
        'deliveryDate',
        'baseGrandTotal',
      ],
    };
  }
}

function invoiceRowValues(row: InvoiceItem): DocValueMap {
  return {
    item: row.item,
    description: row.description,
    rate: row.rate,
    tax: row.tax,
    hsnCode: row.hsnCode,
    setItemDiscountAmount: row.setItemDiscountAmount,
    itemDiscountAmount: row.itemDiscountAmount,
    itemDiscountPercent: row.itemDiscountPercent,
  };
}

function getMakeFromOrderAction(
  fyo: Fyo,
  label: string,
  make: (order: Order) => Promise<Doc | null>
): Action {
  return {
    label,
    group: fyo.t`Create`,
    condition: (doc: Doc) => doc.isSubmitted && !doc.isCancelled,
    action: async (doc: Doc) => {
      const made = await make(doc as Order);
      const { routeTo, showToast } = await Promise.all([
        import('src/utils/ui'),
        import('src/utils/interactive'),
      ]).then(([ui, interactive]) => ({
        routeTo: ui.routeTo,
        showToast: interactive.showToast,
      }));

      if (!made?.name) {
        showToast({
          type: 'info',
          message: fyo.t`Nothing left to create against this order`,
        });
        return;
      }

      await routeTo(`/edit/${made.schemaName}/${made.name}`);
    },
  };
}

export class SalesOrder extends Order {
  get billSchemaName() {
    return ModelNameEnum.SalesInvoice as const;
  }

  get deliverySchemaName() {
    return ModelNameEnum.Shipment as const;
  }

  static getActions(fyo: Fyo): Action[] {
    return [
      getMakeFromOrderAction(fyo, t`Sales Invoice`, (o) => o.getInvoice()),
      getMakeFromOrderAction(fyo, t`Shipment`, (o) => o.getStockTransfer()),
    ];
  }
}

export class PurchaseOrder extends Order {
  get billSchemaName() {
    return ModelNameEnum.PurchaseInvoice as const;
  }

  get deliverySchemaName() {
    return ModelNameEnum.PurchaseReceipt as const;
  }

  static getActions(fyo: Fyo): Action[] {
    return [
      getMakeFromOrderAction(fyo, t`Purchase Invoice`, (o) => o.getInvoice()),
      getMakeFromOrderAction(fyo, t`Purchase Receipt`, (o) =>
        o.getStockTransfer()
      ),
    ];
  }
}

export class SalesOrderItem extends InvoiceItem {}
export class PurchaseOrderItem extends InvoiceItem {}
