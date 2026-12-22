import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { BatchStock, getBatchStock } from 'models/inventory/batchExpiry';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

const columns: [keyof BatchStock, string, 'Data' | 'Date' | 'Float' | 'Int'][] =
  [
    ['batch', t`Batch`, 'Data'],
    ['item', t`Item`, 'Data'],
    ['expiryDate', t`Expiry Date`, 'Date'],
    ['daysLeft', t`Days Left`, 'Int'],
    ['quantity', t`In Stock`, 'Float'],
  ];

/** Batches in stock by expiry, to sell or return them before they lapse. */
export class BatchExpiry extends Report {
  static get title(): string {
    return t`Batch Expiry`;
  }

  static reportName = 'batch-expiry';

  asOfDate?: string;
  withinDays?: number;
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
    this.withinDays ??= 90;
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
        fieldtype: 'Int',
        fieldname: 'withinDays',
        label: t`Expiring Within (Days)`,
        placeholder: t`Days`,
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
      width: fieldname === 'item' ? 2 : 1,
      align: fieldtype === 'Float' || fieldtype === 'Int' ? 'right' : 'left',
    }));
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const within =
        this.withinDays === undefined || this.withinDays === null
          ? undefined
          : Number(this.withinDays);
      const rows = await getBatchStock(this.fyo, this.asOfDate!, within);
      this.reportData = rows.map((row) => this.getReportRow(row));
    } finally {
      this.loading = false;
    }
  }

  getReportRow(row: BatchStock): ReportRow {
    return {
      cells: columns.map(([fieldname, , fieldtype]) => {
        const rawValue = row[fieldname];
        let value = rawValue === null ? '' : String(rawValue);
        if (fieldtype === 'Date' && rawValue) {
          value = this.fyo.format(new Date(rawValue as string), 'Date');
        }
        return {
          value,
          rawValue: rawValue ?? '',
          align:
            fieldtype === 'Float' || fieldtype === 'Int' ? 'right' : 'left',
          width: fieldname === 'item' ? 2 : 1,
          color:
            fieldname === 'daysLeft' &&
            typeof rawValue === 'number' &&
            rawValue < 0
              ? 'red'
              : undefined,
        };
      }),
    };
  }
}
