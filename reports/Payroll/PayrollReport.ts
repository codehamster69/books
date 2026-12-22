import { Fyo } from 'fyo';
import { Action } from 'fyo/model/types';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportRow } from 'reports/types';

export type Values = Record<string, string | number>;
export type Table = {
  columns: ColumnField[];
  rows: Values[];
  /** Bold lines below the rows */
  footer?: Values[];
};

export function column(
  fieldname: string,
  label: string,
  fieldtype: 'Data' | 'Float' | 'Currency' = 'Currency',
  width = 1
): ColumnField {
  const align = fieldtype === 'Data' ? 'left' : 'right';
  return { fieldname, label, fieldtype, width, align };
}

export abstract class PayrollReport extends Report {
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.PayRun,
      ModelNameEnum.Employee,
      ModelNameEnum.TaxDeclaration,
      ModelNameEnum.PayrollSettings,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  abstract getTable(): Promise<Table>;

  setDefaultFilters(): void | Promise<void> {
    return;
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  /** Which columns show depends on the data, so setReportData sets them. */
  getColumns(): ColumnField[] {
    return this.columns;
  }

  async setReportData() {
    this.shouldRefresh = false;
    this.loading = true;
    try {
      await this.setDefaultFilters();
      const { columns, rows, footer = [] } = await this.getTable();
      this.columns = columns;
      this.reportData = rows.length
        ? [
            ...rows.map((row) => this.getRow(row, false)),
            ...footer.map((row) => this.getRow(row, true)),
          ]
        : [];
    } finally {
      this.loading = false;
    }
  }

  getRow(values: Values, bold: boolean): ReportRow {
    return {
      cells: this.columns.map(({ fieldname, fieldtype, width, align }) => {
        const raw = values[fieldname] ?? '';
        let value = String(raw);
        if (typeof raw === 'number') {
          value =
            fieldtype === 'Currency'
              ? this.fyo.format(this.fyo.pesa(raw), 'Currency')
              : String(Number(raw.toFixed(2)));
        }
        return { value, rawValue: raw, width, align, bold };
      }),
    };
  }

  /** A line adding up the given columns, named in the first column. */
  getTotal(label: string, first: string, rows: Values[], keys: string[]) {
    const total: Values = { [first]: label };
    for (const key of keys) {
      total[key] = rows.reduce(
        (sum, row) => sum.add(Number(row[key] ?? 0)),
        this.fyo.pesa(0)
      ).float;
    }
    return total;
  }
}
