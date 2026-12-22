import { Fyo, t } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { Report } from 'reports/Report';
import { ColumnField, ReportData } from 'reports/types';
import { Field } from 'schemas/types';
import { GstIssue, getGstIssues } from './gstIssues';

/**
 * Lists every GST problem in a period, errors first. Clicking a row opens the
 * voucher or party that needs fixing.
 */
export class GstCheck extends Report {
  static get title(): string {
    return t`GST Check`;
  }

  static reportName = 'gst-check';

  fromDate?: string;
  toDate?: string;
  eInvoice?: boolean;
  loading = false;
  issues: GstIssue[] = [];

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Party,
      ModelNameEnum.Item,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    const lastMonth = DateTime.local().minus({ months: 1 });
    this.fromDate ??= lastMonth.startOf('month').toISODate();
    this.toDate ??= lastMonth.endOf('month').toISODate();
  }

  async setReportData(): Promise<void> {
    this.loading = true;
    this.issues = await getGstIssues(this.fyo, this.fromDate!, this.toDate!, {
      eInvoice: !!this.eInvoice,
    });
    this.reportData = this.getRows(this.issues);
    this.loading = false;
  }

  getRows(issues: GstIssue[]): ReportData {
    if (!issues.length) {
      const message = t`No GST problems found in this period.`;
      return [
        {
          cells: [
            { align: 'left', rawValue: '', value: '', width: 0.7 },
            { align: 'left', rawValue: '', value: '', width: 1 },
            { align: 'left', rawValue: '', value: '', width: 1.2 },
            { align: 'left', rawValue: '', value: '', width: 1.2 },
            { align: 'left', rawValue: message, value: message, width: 4 },
          ],
        },
      ];
    }

    return issues.map((issue) => {
      const text = (value: string | undefined, width: number) => ({
        align: 'left' as const,
        rawValue: value ?? '',
        value: value ?? '',
        width,
      });
      const date = issue.date
        ? this.fyo.format(DateTime.fromISO(issue.date).toJSDate(), 'Date')
        : '';
      return {
        cells: [
          {
            ...text(issue.level === 'Error' ? t`Error` : t`Warning`, 0.7),
            color: issue.level === 'Error' ? ('red' as const) : undefined,
          },
          { ...text(date, 1), rawValue: issue.date ?? '' },
          text(issue.name, 1.2),
          text(issue.party, 1.2),
          text(issue.problem, 4),
        ],
        document:
          issue.schemaName && issue.name
            ? { schemaName: issue.schemaName, name: issue.name }
            : undefined,
      };
    });
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        label: t`From Date`,
        placeholder: t`From Date`,
        fieldname: 'fromDate',
      },
      {
        fieldtype: 'Date',
        label: t`To Date`,
        placeholder: t`To Date`,
        fieldname: 'toDate',
      },
      {
        fieldtype: 'Check',
        label: t`E-invoice checks`,
        fieldname: 'eInvoice',
      },
    ];
  }

  getColumns(): ColumnField[] {
    return [
      { label: t`Level`, fieldname: 'level', fieldtype: 'Data', width: 0.7 },
      { label: t`Date`, fieldname: 'date', fieldtype: 'Date', width: 1 },
      { label: t`Voucher`, fieldname: 'name', fieldtype: 'Data', width: 1.2 },
      { label: t`Party`, fieldname: 'party', fieldtype: 'Data', width: 1.2 },
      { label: t`Problem`, fieldname: 'problem', fieldtype: 'Data', width: 4 },
    ];
  }

  getActions() {
    return [];
  }
}
