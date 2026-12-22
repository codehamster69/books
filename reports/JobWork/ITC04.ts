import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { getJobWork } from './jobWorkData';

/**
 * Form GST ITC-04: goods sent to job workers and received back in a period,
 * with the original challan, and goods still with them.
 */
export class ITC04 extends Report {
  static get title(): string {
    return t`ITC-04 Job Work`;
  }

  static reportName = 'itc-04';

  fromDate?: string;
  toDate?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    fyo.doc.observer.on('sync:StockMovement', () => {
      this.shouldRefresh = true;
    });
  }

  setDefaultFilters() {
    // The half year that ended last (Apr-Sep or Oct-Mar).
    const today = DateTime.local();
    const end =
      today.month >= 10
        ? DateTime.local(today.year, 9, 30)
        : today.month >= 4
        ? DateTime.local(today.year, 3, 31)
        : DateTime.local(today.year - 1, 9, 30);
    this.toDate ??= end.toISODate();
    this.fromDate ??= end.plus({ days: 1 }).minus({ months: 6 }).toISODate();
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'fromDate',
        label: t`From Date`,
        placeholder: t`From Date`,
        required: true,
      },
      {
        fieldtype: 'Date',
        fieldname: 'toDate',
        label: t`To Date`,
        placeholder: t`To Date`,
        required: true,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    const text = (
      fieldname: string,
      label: string,
      width = 1
    ): ColumnField => ({
      fieldname,
      label,
      fieldtype: 'Data',
      width,
    });
    return [
      text('challan', t`Challan`),
      text('date', t`Date`),
      text('jobWorker', t`Job Worker`, 1.5),
      text('gstin', t`GSTIN`, 1.3),
      text('item', t`Item`, 1.5),
      text('hsn', t`HSN`),
      { ...text('quantity', t`Quantity`), align: 'right' },
      { ...text('value', t`Value / Original`, 1.3), align: 'right' },
    ];
  }

  cells(values: string[], bold = false): ReportRow {
    const widths = [1, 1, 1.5, 1.3, 1.5, 1, 1, 1.3];
    const cells: ReportCell[] = values.map((value, i) => ({
      value,
      rawValue: value,
      bold,
      width: widths[i],
      align: i >= 6 ? 'right' : 'left',
    }));
    return { cells };
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const data = await getJobWork(this.fyo, {
        fromDate: this.fromDate!,
        toDate: this.toDate!,
      });
      const rows: ReportRow[] = [];
      const blank = () => this.cells(['', '', '', '', '', '', '', '']);
      const qty = (q: number, unit: string) => `${q} ${unit}`.trim();

      rows.push(this.cells([t`Goods sent to job workers`], true));
      for (const s of data.sent) {
        rows.push(
          this.cells([
            s.challan,
            s.date,
            s.jobWorker,
            s.gstin,
            s.item,
            s.hsn,
            qty(s.quantity, s.unit),
            this.fyo.format(this.fyo.pesa(s.value), 'Currency'),
          ])
        );
      }
      rows.push(blank());
      rows.push(this.cells([t`Goods received back`], true));
      for (const r of data.received) {
        rows.push(
          this.cells([
            r.challan,
            r.date,
            r.jobWorker,
            r.gstin,
            r.item,
            '',
            qty(r.quantity, r.unit),
            `${r.originalChallan} (${r.originalDate})`,
          ])
        );
      }
      rows.push(blank());
      rows.push(this.cells([t`Still with job workers`], true));
      for (const p of data.pending) {
        rows.push(
          this.cells([
            p.challan,
            p.date,
            p.jobWorker,
            '',
            p.item,
            '',
            String(p.quantity),
            p.overdue
              ? t`${p.days} days: over the limit, treat as supplied`
              : t`${p.days} days`,
          ])
        );
      }
      // Pad short header rows to the column count.
      for (const row of rows) {
        while (row.cells.length < 8) {
          row.cells.push({ value: '', rawValue: '', width: 1 });
        }
      }
      this.reportData = rows;
    } finally {
      this.loading = false;
    }
  }
}
