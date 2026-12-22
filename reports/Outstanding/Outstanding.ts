import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { DEFAULT_MONEY_SCALE } from 'utils/exactMoney';
import type {
  OutstandingAmounts,
  OutstandingInvoiceType,
  OutstandingPartyTotals,
} from './types';

const amountColumns: [keyof OutstandingAmounts, string][] = [
  ['days0To30', t`0–30 Days`],
  ['days31To60', t`31–60 Days`],
  ['days61To90', t`61–90 Days`],
  ['days91Plus', t`91+ Days`],
  ['onAccount', t`On Account`],
  ['total', t`Total`],
];

abstract class Outstanding extends Report {
  abstract readonly invoiceType: OutstandingInvoiceType;
  asOfDate?: string;
  party?: string;
  loading = false;
  private request = 0;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Payment,
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
      fyo.doc.observer.on(`delete:${name}`, refresh);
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
    return [
      {
        fieldname: 'party',
        fieldtype: 'Data',
        label: t`Party`,
        width: 2,
        align: 'left',
      },
      ...amountColumns.map(([fieldname, label]) => ({
        fieldname,
        label,
        fieldtype: 'Currency' as const,
        width: 1,
        align: 'right' as const,
      })),
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    const request = ++this.request;
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const store = this.fyo.pesa(0).store;
      const dot = store.indexOf('.');
      const moneyScale =
        dot === -1 ? DEFAULT_MONEY_SCALE : store.length - dot - 1;
      const rows = await this.fyo.db.getOutstanding({
        invoiceType: this.invoiceType,
        asOfDate: this.asOfDate!,
        party: this.party,
        moneyScale,
      });
      if (request === this.request) {
        this.reportData = rows.map((row) => this.getReportRow(row));
      }
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  getReportRow(row: OutstandingPartyTotals): ReportRow {
    return {
      cells: [
        { value: row.party, rawValue: row.party, align: 'left', width: 2 },
        ...amountColumns.map(([fieldname]) => ({
          value: this.fyo.format(this.fyo.pesa(row[fieldname]), 'Currency'),
          rawValue: row[fieldname],
          align: 'right' as const,
          width: 1,
          bold: fieldname === 'total',
        })),
      ],
    };
  }
}

export class OutstandingReceivables extends Outstanding {
  static get title(): string {
    return t`Outstanding Receivables`;
  }

  static reportName = 'outstanding-receivables';
  readonly invoiceType = ModelNameEnum.SalesInvoice;
}

export class OutstandingPayables extends Outstanding {
  static get title(): string {
    return t`Outstanding Payables`;
  }

  static reportName = 'outstanding-payables';
  readonly invoiceType = ModelNameEnum.PurchaseInvoice;
}
