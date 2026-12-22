import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { getBudgetVsActual, getCostCenterSummary } from './costCenterData';

type Cell = string | number | null;

/** A report of plain rows: text in the first column, amounts after it. */
abstract class SimpleReport extends Report {
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    fyo.doc.observer.on('sync:AccountingLedgerEntry', () => {
      this.shouldRefresh = true;
    });
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  abstract getColumnTypes(): ('Data' | 'Currency' | 'Float')[];

  makeRow(values: Cell[], bold = false, indent = 0): ReportRow {
    const types = this.getColumnTypes();
    const cells: ReportCell[] = values.map((value, i) => {
      const type = types[i];
      if (type === 'Data') {
        const text = String(value ?? '');
        return { value: text, rawValue: text, bold, indent, width: 2 };
      }
      const empty = value === null || value === '';
      return {
        value: empty
          ? ''
          : type === 'Currency'
          ? this.fyo.format(this.fyo.pesa(Number(value)), 'Currency')
          : `${Number(value).toFixed(1)}%`,
        rawValue: empty ? '' : Number(value),
        bold,
        align: 'right',
        width: 1,
        color: !empty && Number(value) < 0 ? 'red' : undefined,
      };
    });
    return { cells };
  }
}

function financialYearStart() {
  const today = DateTime.now();
  const year = today.month >= 4 ? today.year : today.year - 1;
  return DateTime.local(year, 4, 1).toISODate();
}

const dateFilters = (): Field[] => [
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

/** Income, expense and profit of each cost centre in a period. */
export class CostCenterSummary extends SimpleReport {
  static get title(): string {
    return t`Cost Centre Summary`;
  }

  static reportName = 'cost-center-summary';

  fromDate?: string;
  toDate?: string;

  setDefaultFilters() {
    this.fromDate ??= financialYearStart();
    this.toDate ??= DateTime.now().toISODate();
  }

  getFilters(): Field[] {
    return dateFilters();
  }

  getColumnTypes() {
    return ['Data', 'Currency', 'Currency', 'Currency'] as const as (
      | 'Data'
      | 'Currency'
    )[];
  }

  getColumns(): ColumnField[] {
    return [
      {
        fieldname: 'costCenter',
        label: t`Cost Centre`,
        fieldtype: 'Data',
        width: 2,
      },
      { fieldname: 'income', label: t`Income`, fieldtype: 'Currency' },
      { fieldname: 'expense', label: t`Expense`, fieldtype: 'Currency' },
      { fieldname: 'net', label: t`Profit`, fieldtype: 'Currency' },
    ].map(
      (c) =>
        ({
          align: c.fieldtype === 'Data' ? 'left' : 'right',
          ...c,
        } as ColumnField)
    );
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const rows = await getCostCenterSummary(this.fyo, {
        fromDate: this.fromDate!,
        toDate: this.toDate!,
      });
      const data = rows.map((row) =>
        this.makeRow(
          [
            row.costCenter || t`Not allocated`,
            row.income,
            row.expense,
            row.net,
          ],
          row.isGroup,
          row.depth
        )
      );
      // Groups already include their children, so total the top level.
      const top = rows.filter((row) => !row.parent);
      const sum = (key: 'income' | 'expense' | 'net') =>
        Math.round(top.reduce((s, r) => s + r[key], 0) * 100) / 100;
      data.push(this.makeRow(['', null, null, null]));
      data.push(
        this.makeRow(
          [t`Total`, sum('income'), sum('expense'), sum('net')],
          true
        )
      );
      this.reportData = data;
    } finally {
      this.loading = false;
    }
  }
}

/** Each budgeted account against what was actually posted. */
export class BudgetVsActual extends SimpleReport {
  static get title(): string {
    return t`Budget vs Actual`;
  }

  static reportName = 'budget-vs-actual';

  budget?: string;

  setDefaultFilters() {
    return;
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Link',
        target: 'Budget',
        fieldname: 'budget',
        label: t`Budget`,
        placeholder: t`Budget`,
        required: true,
      } as Field,
    ];
  }

  getColumnTypes() {
    return ['Data', 'Currency', 'Currency', 'Currency', 'Float'] as (
      | 'Data'
      | 'Currency'
      | 'Float'
    )[];
  }

  getColumns(): ColumnField[] {
    return [
      { fieldname: 'account', label: t`Account`, fieldtype: 'Data', width: 2 },
      { fieldname: 'budget', label: t`Budget`, fieldtype: 'Currency' },
      { fieldname: 'actual', label: t`Actual`, fieldtype: 'Currency' },
      { fieldname: 'variance', label: t`Variance`, fieldtype: 'Currency' },
      { fieldname: 'used', label: t`Used`, fieldtype: 'Float' },
    ].map(
      (c) =>
        ({
          align: c.fieldtype === 'Data' ? 'left' : 'right',
          ...c,
        } as ColumnField)
    );
  }

  async setReportData() {
    this.shouldRefresh = false;
    if (!this.budget) {
      this.reportData = [];
      return;
    }
    this.loading = true;
    try {
      const lines = await getBudgetVsActual(this.fyo, this.budget);
      const data: ReportRow[] = [];
      for (const [rootType, label] of [
        ['Income', t`Income`],
        ['Expense', t`Expense`],
      ] as const) {
        const group = lines.filter((line) => line.rootType === rootType);
        if (!group.length) {
          continue;
        }
        data.push(this.makeRow([label, null, null, null, null], true));
        for (const line of group) {
          data.push(
            this.makeRow(
              [
                line.account,
                line.budget,
                line.actual,
                line.variance,
                line.used,
              ],
              false,
              1
            )
          );
        }
        const budget = group.reduce((s, l) => s + l.budget, 0);
        const actual = group.reduce((s, l) => s + l.actual, 0);
        data.push(
          this.makeRow(
            [
              t`Total ${label}`,
              budget,
              actual,
              Math.round((actual - budget) * 100) / 100,
              budget ? Math.round((actual / budget) * 1000) / 10 : null,
            ],
            true
          )
        );
        data.push(this.makeRow(['', null, null, null, null]));
      }
      this.reportData = data;
    } finally {
      this.loading = false;
    }
  }
}
