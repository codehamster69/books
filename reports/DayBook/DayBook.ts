import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportData, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromParts,
  unitsToDecimal,
} from 'utils/exactMoney';
import { DayBookVoucher, getVoucherSchemas } from './types';

export class DayBook extends Report {
  static get title(): string {
    return t`Day Book`;
  }

  static reportName = 'day-book';
  usePagination = true;
  loading = false;
  fromDate?: string;
  toDate?: string;
  referenceType = 'All';
  page = 1;
  pageSize = 500;
  rowCount = 0;
  private request = 0;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const { name } of getVoucherSchemas(fyo.schemaMap)) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
      fyo.doc.observer.on(`delete:${name}`, refresh);
      fyo.doc.observer.on(`rename:${name}`, refresh);
    }
  }

  get pageCount() {
    return Math.max(1, Math.ceil(this.rowCount / this.pageSize));
  }

  async setPage(page: number) {
    this.page = page;
    await this.setReportData();
  }

  setDefaultFilters() {
    const today = DateTime.now().toISODate();
    this.fromDate ??= today;
    this.toDate ??= today;
    this.referenceType ??= 'All';
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'fromDate',
        label: t`From Date`,
      },
      {
        fieldtype: 'Date',
        fieldname: 'toDate',
        label: t`To Date`,
      },
      {
        fieldtype: 'Select',
        fieldname: 'referenceType',
        label: t`Voucher Type`,
        options: [
          { label: t`All`, value: 'All' },
          ...getVoucherSchemas(this.fyo.schemaMap).map(({ label, name }) => ({
            label,
            value: name,
          })),
        ],
      },
    ];
  }

  getColumns(): ColumnField[] {
    return [
      { fieldname: 'date', label: t`Date`, fieldtype: 'Date' },
      { fieldname: 'referenceType', label: t`Voucher Type`, fieldtype: 'Data' },
      {
        fieldname: 'referenceName',
        label: t`Voucher Number`,
        fieldtype: 'Data',
      },
      {
        fieldname: 'party',
        label: t`Party / Account`,
        fieldtype: 'Data',
        width: 1.5,
      },
      {
        fieldname: 'debit',
        label: t`Debit`,
        fieldtype: 'Currency',
        align: 'right',
      },
      {
        fieldname: 'credit',
        label: t`Credit`,
        fieldtype: 'Currency',
        align: 'right',
      },
    ];
  }

  async setReportData(filter?: string) {
    if (filter) {
      this.page = 1;
    }

    const request = ++this.request;
    this.loading = true;
    try {
      const result = await this.fyo.db.getDayBookPage({
        ...this.queryDatesAndType(),
        page: this.page,
        pageSize: this.pageSize,
      });
      if (request === this.request) {
        this.page = result.page;
        this.rowCount = result.count;
        this.reportData = result.rows.map((row) => this.renderRow(row));
        this.shouldRefresh = false;
      }
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  async getOutputData(): Promise<ReportData> {
    if (this.pageCount === 1) {
      return this.reportData;
    }

    const filters = this.queryDatesAndType();
    const rows: ReportData = [];
    const pageSize = 5000;
    for (let page = 1; ; page++) {
      const result = await this.fyo.db.getDayBookPage({
        ...filters,
        page,
        pageSize,
      });
      if (result.page !== page) {
        break;
      }
      rows.push(...result.rows.map((row) => this.renderRow(row)));
      if (page * pageSize >= result.count) {
        break;
      }
    }
    return rows;
  }

  private queryDatesAndType() {
    this.setDefaultFilters();
    return {
      fromDate: this.fromDate!,
      toDate: this.toDate!,
      referenceType: this.referenceType,
      moneyScale: this.moneyScale,
    };
  }

  private renderRow(row: DayBookVoucher): ReportRow {
    const scale = this.moneyScale;
    const raw = {
      date: row.date,
      referenceType: row.referenceType,
      referenceName: row.referenceName,
      party: row.party,
      debit: unitsToDecimal(
        unitsFromParts(row.debitWhole, row.debitFrac, scale),
        scale
      ),
      credit: unitsToDecimal(
        unitsFromParts(row.creditWhole, row.creditFrac, scale),
        scale
      ),
    };
    return {
      document: { schemaName: row.referenceType, name: row.referenceName },
      cells: this.columns.map(({ fieldname, fieldtype, align, width }) => {
        const rawValue = raw[fieldname as keyof typeof raw];
        let value = rawValue;
        if (fieldname === 'referenceType') {
          value = this.fyo.schemaMap[rawValue]?.label ?? rawValue;
        } else if (fieldtype === 'Currency') {
          value = this.fyo.format(this.fyo.pesa(rawValue), fieldtype);
        } else if (fieldtype === 'Date') {
          value = this.fyo.format(rawValue, fieldtype);
        }
        return { rawValue, value, align, width };
      }),
    };
  }

  private get moneyScale() {
    return (
      this.fyo.singles.SystemSettings?.internalPrecision ?? DEFAULT_MONEY_SCALE
    );
  }
}
