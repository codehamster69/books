import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import {
  getPendingOrderLines,
  PendingOrderLine,
} from 'models/baseModels/Order/fulfilment';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

type Column = [
  keyof PendingOrderLine | 'toDeliver' | 'toBill',
  string,
  'Data' | 'Date' | 'Float'
];

const columns: Column[] = [
  ['order', t`Order`, 'Data'],
  ['date', t`Date`, 'Date'],
  ['deliveryDate', t`Expected Delivery`, 'Date'],
  ['party', t`Party`, 'Data'],
  ['item', t`Item`, 'Data'],
  ['ordered', t`Ordered`, 'Float'],
  ['toDeliver', t`To Deliver`, 'Float'],
  ['toBill', t`To Bill`, 'Float'],
];

/** Order lines still waiting to be delivered or billed. */
abstract class PendingOrders extends Report {
  abstract readonly orderType:
    | ModelNameEnum.SalesOrder
    | ModelNameEnum.PurchaseOrder;
  party?: string;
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
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    return;
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Link',
        fieldname: 'party',
        target: 'Party',
        label: t`Party`,
        placeholder: t`Party`,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    return columns.map(([fieldname, label, fieldtype]) => ({
      fieldname,
      label,
      fieldtype,
      width: fieldname === 'party' || fieldname === 'item' ? 2 : 1,
      align: fieldtype === 'Float' ? 'right' : 'left',
    }));
  }

  async setReportData() {
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const lines = await getPendingOrderLines(
        this.fyo,
        this.orderType,
        this.party
      );
      this.reportData = lines.map((line) => this.getReportRow(line));
    } finally {
      this.loading = false;
    }
  }

  getReportRow(line: PendingOrderLine): ReportRow {
    const values = {
      ...line,
      toDeliver: line.ordered - line.delivered,
      toBill: line.ordered - line.billed,
    };
    return {
      cells: columns.map(([fieldname, , fieldtype]) => {
        const rawValue = values[fieldname as keyof typeof values];
        return {
          value:
            fieldtype === 'Date' && rawValue
              ? this.fyo.format(new Date(rawValue as string), 'Date')
              : String(rawValue ?? ''),
          rawValue: rawValue as string | number,
          align: fieldtype === 'Float' ? 'right' : 'left',
          width: fieldname === 'party' || fieldname === 'item' ? 2 : 1,
        };
      }),
    };
  }
}

export class PendingSalesOrders extends PendingOrders {
  static get title(): string {
    return t`Pending Sales Orders`;
  }

  static reportName = 'pending-sales-orders';
  readonly orderType = ModelNameEnum.SalesOrder;
}

export class PendingPurchaseOrders extends PendingOrders {
  static get title(): string {
    return t`Pending Purchase Orders`;
  }

  static reportName = 'pending-purchase-orders';
  readonly orderType = ModelNameEnum.PurchaseOrder;
}
