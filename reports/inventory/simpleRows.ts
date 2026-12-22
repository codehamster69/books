import type { Fyo } from 'fyo';
import { ColumnField, ReportRow } from 'reports/types';
import { RawValue } from 'schemas/types';

export type SimpleColumn = [string, string, 'Data' | 'Float' | 'Currency'];

export function getSimpleColumns(columns: SimpleColumn[]): ColumnField[] {
  return columns.map(([fieldname, label, fieldtype]) => ({
    fieldname,
    label,
    fieldtype,
    width: fieldname === 'item' ? 2 : 1,
    align: fieldtype === 'Data' ? 'left' : 'right',
  }));
}

/** A blank cell (null or missing) means "not known", which is not zero. */
export function getSimpleRow(
  fyo: Fyo,
  columns: SimpleColumn[],
  values: Record<string, RawValue | undefined>,
  isTotal = false
): ReportRow {
  return {
    cells: columns.map(([fieldname, , fieldtype]) => {
      const raw = values[fieldname] ?? '';
      let value = String(raw);
      if (raw !== '' && fieldtype === 'Currency') {
        value = fyo.format(fyo.pesa(raw as number), 'Currency');
      }
      return {
        value,
        rawValue: raw,
        align: fieldtype === 'Data' ? 'left' : 'right',
        width: fieldname === 'item' ? 2 : 1,
        bold: isTotal,
      };
    }),
  };
}

export const roundQuantity = (value: number) => Math.round(value * 1e6) / 1e6;
