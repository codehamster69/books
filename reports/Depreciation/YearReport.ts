import { Fyo, t } from 'fyo';
import { ModelNameEnum } from 'models/types';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

export type YearColumn = [
  fieldname: string,
  label: string,
  fieldtype: 'Data' | 'Float' | 'Currency',
  width: number
];

/** A report for one financial year, with text and money (paise) columns */
export abstract class YearReport extends Report {
  financialYear?: string;
  loading = false;
  abstract columnList: YearColumn[];
  /** Month (1 to 12) in which the report's financial year starts */
  startMonth = 4;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.FixedAsset,
      ModelNameEnum.TaxBlockOpening,
      ModelNameEnum.JournalEntry,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`delete:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  get currentYear(): number {
    const today = new Date();
    const year = today.getFullYear();
    return today.getMonth() + 1 >= this.startMonth ? year : year - 1;
  }

  setDefaultFilters() {
    this.financialYear ??= String(this.currentYear);
  }

  getFilters(): Field[] {
    const years = Array.from({ length: 10 }, (_, i) => this.currentYear - i);
    return [
      {
        fieldtype: 'Select',
        fieldname: 'financialYear',
        label: t`Financial Year`,
        options: years.map((year) => ({
          value: String(year),
          label:
            this.startMonth === 1
              ? String(year)
              : `${year}-${String(year + 1).slice(2)}`,
        })),
      },
    ];
  }

  getColumns(): ColumnField[] {
    return this.columnList.map(([fieldname, label, fieldtype, width]) => ({
      fieldname,
      label,
      fieldtype,
      width,
      align: fieldtype === 'Data' ? 'left' : 'right',
    }));
  }

  /** Currency values are given in paise */
  getRow(values: Record<string, string | number>, bold = false): ReportRow {
    return {
      cells: this.columnList.map(
        ([fieldname, , fieldtype, width]): ReportCell => {
          let rawValue = values[fieldname] ?? '';
          let value = String(rawValue);
          if (fieldtype === 'Currency' && typeof rawValue === 'number') {
            rawValue = rawValue / 100;
            value = this.fyo.format(this.fyo.pesa(rawValue), 'Currency');
          }
          return {
            value,
            rawValue,
            width,
            bold,
            align: fieldtype === 'Data' ? 'left' : 'right',
          };
        }
      ),
    };
  }

  getTotalRow(lines: object[]): ReportRow {
    const values: Record<string, string | number> = {};
    for (const [fieldname, , fieldtype] of this.columnList) {
      if (fieldtype === 'Currency') {
        values[fieldname] = lines.reduce<number>(
          (sum, line) =>
            sum + Number((line as Record<string, unknown>)[fieldname]),
          0
        );
      }
    }
    values[this.columnList[0][0]] = t`Total`;
    return this.getRow(values, true);
  }
}
