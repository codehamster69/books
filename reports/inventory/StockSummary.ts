import { Fyo, t } from 'fyo';
import type { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import type { ColumnField } from 'reports/types';
import type { Field } from 'schemas/types';
import type { StockSummaryRow } from './stockSummaryTypes';

export class StockSummary extends Report {
  static get title(): string {
    return t`Stock Summary`;
  }

  static reportName = 'stock-summary';
  static isInventory = true;

  loading = false;
  fromDate?: string;
  toDate?: string;
  item?: string;
  location?: string;
  groupByLocation = false;

  private defaultsSet = false;
  private request = 0;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => {
      this.shouldRefresh = true;
    };
    for (const event of ['insert', 'update', 'delete', 'deleteAll']) {
      fyo.db.observer.on(`${event}:${ModelNameEnum.StockLedgerEntry}`, refresh);
    }
  }

  setDefaultFilters() {
    if (this.defaultsSet) {
      return;
    }

    const today = DateTime.now();
    this.fromDate ??= today.minus({ years: 1 }).toISODate();
    this.toDate ??= today.toISODate();
    this.defaultsSet = true;
  }

  getFilters(): Field[] {
    return [
      {
        fieldname: 'fromDate',
        fieldtype: 'Date',
        label: t`From Date`,
        placeholder: t`From Date`,
      },
      {
        fieldname: 'toDate',
        fieldtype: 'Date',
        label: t`To Date`,
        placeholder: t`To Date`,
      },
      {
        fieldname: 'item',
        fieldtype: 'Link',
        label: t`Item`,
        placeholder: t`Item`,
        target: 'Item',
      },
      {
        fieldname: 'location',
        fieldtype: 'Link',
        label: t`Location`,
        placeholder: t`Location`,
        target: 'Location',
      },
      {
        fieldname: 'groupByLocation',
        fieldtype: 'Check',
        label: t`Group by Location`,
      },
    ];
  }

  getColumns(): ColumnField[] {
    const columns: ColumnField[] = [
      { fieldname: 'item', fieldtype: 'Link', label: t`Item` },
    ];
    if (this.groupByLocation) {
      columns.push({
        fieldname: 'location',
        fieldtype: 'Link',
        label: t`Location`,
      });
    }
    columns.push(
      {
        fieldname: 'openingQuantity',
        fieldtype: 'Float',
        label: t`Opening Qty.`,
      },
      {
        fieldname: 'openingValue',
        fieldtype: 'Currency',
        label: t`Opening Value`,
      },
      {
        fieldname: 'inwardQuantity',
        fieldtype: 'Float',
        label: t`Inward Qty.`,
      },
      {
        fieldname: 'inwardValue',
        fieldtype: 'Currency',
        label: t`Inward Value`,
      },
      {
        fieldname: 'outwardQuantity',
        fieldtype: 'Float',
        label: t`Outward Qty.`,
      },
      {
        fieldname: 'outwardValue',
        fieldtype: 'Currency',
        label: t`Outward Value`,
      },
      {
        fieldname: 'closingQuantity',
        fieldtype: 'Float',
        label: t`Closing Qty.`,
      },
      {
        fieldname: 'closingValue',
        fieldtype: 'Currency',
        label: t`Closing Value`,
      }
    );
    return columns;
  }

  async setReportData() {
    const request = ++this.request;
    this.loading = true;
    this.shouldRefresh = false;
    const columns = this.getColumns();
    try {
      const rows = await this.fyo.db.getStockSummary({
        fromDate: this.fromDate
          ? DateTime.fromISO(this.fromDate).startOf('day').toUTC().toISO()
          : undefined,
        toDateExclusive: this.toDate
          ? DateTime.fromISO(this.toDate)
              .plus({ days: 1 })
              .startOf('day')
              .toUTC()
              .toISO()
          : undefined,
        item: this.item,
        location: this.location,
        groupByLocation: this.groupByLocation,
        moneyScale: this.fyo.pesa(0).internal.precision,
      });
      if (request !== this.request) {
        return;
      }

      this.reportData = rows.map((row) => ({
        cells: columns.map(({ fieldname, fieldtype }) => {
          const rawValue = row[fieldname as keyof StockSummaryRow];
          if (fieldtype === 'Currency') {
            const amount = this.fyo.pesa(rawValue as string);
            return {
              rawValue,
              value: this.fyo.format(amount, fieldtype),
              align: 'right',
            };
          }
          return {
            rawValue,
            value: this.fyo.format(rawValue, fieldtype),
            align: fieldtype === 'Float' ? 'right' : 'left',
          };
        }),
      }));
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }
}
