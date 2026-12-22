import { t } from 'fyo';
import { PRODUCT_NAME } from 'utils/brand';
import { Action } from 'fyo/model/types';
import { Verb } from 'fyo/telemetry/types';
import { getIsNullOrUndef } from 'utils';
import { generateCSV, guardFormulas } from 'utils/csvParser';
import { generateXLSX } from 'utils/xlsx';
import { Report } from './Report';
import { ExportExtention, ReportCell } from './types';

interface JSONExport {
  columns: { fieldname: string; label: string }[];
  rows: Record<string, unknown>[];
  filters: Record<string, string>;
  timestamp: string;
  reportName: string;
  softwareName: string;
  softwareVersion: string;
}

export default function getCommonExportActions(report: Report): Action[] {
  const exportExtention = ['xlsx', 'csv', 'json'] as ExportExtention[];

  return exportExtention.map((ext) => ({
    group: t`Export`,
    label: ext === 'xlsx' ? EXCEL_LABEL : ext.toUpperCase(),
    type: 'primary',
    action: async () => {
      await exportReport(ext, report);
    },
  }));
}

export const EXCEL_LABEL = 'Excel';

/** Excel export for reports that build their own export actions. */
export function getExcelExportAction(report: Report): Action {
  return {
    group: t`Export`,
    label: EXCEL_LABEL,
    type: 'primary',
    action: async () => {
      await exportReport('xlsx', report);
    },
  };
}

async function exportReport(extention: ExportExtention, report: Report) {
  // Loaded lazily so that reports can run outside the UI, e.g. in tests
  const { getSavePath } = await import('src/utils/ui');
  const { filePath, canceled } = await getSavePath(
    report.reportName,
    extention
  );

  if (canceled || !filePath) {
    return;
  }

  const rows = await report.getOutputData();
  if (extention === 'xlsx') {
    const data = await getXlsxData(report, rows);
    await saveExportData(data, filePath);
    report.fyo.telemetry.log(Verb.Exported, report.reportName, { extention });
    return;
  }

  let data = '';
  if (extention === 'csv') {
    data = getCsvData(report, rows);
  } else if (extention === 'json') {
    data = getJsonData(report, rows);
  }

  if (!data.length) {
    return;
  }

  await saveExportData(data, filePath);
  report.fyo.telemetry.log(Verb.Exported, report.reportName, { extention });
}

function getJsonData(report: Report, rows: Report['reportData']): string {
  const exportObject: JSONExport = {
    columns: [],
    rows: [],
    filters: {},
    timestamp: '',
    reportName: '',
    softwareName: '',
    softwareVersion: '',
  };

  const columns = report.columns;
  const displayPrecision =
    (report.fyo.singles.SystemSettings?.displayPrecision as number) ?? 2;

  /**
   * Set columns as list of fieldname, label
   */
  exportObject.columns = columns.map(({ fieldname, label }) => ({
    fieldname,
    label,
  }));

  /**
   * Set rows as fieldname: value map
   */
  for (const row of rows) {
    if (row.isEmpty) {
      continue;
    }

    const rowObj: Record<string, unknown> = {};
    for (let c = 0; c < row.cells.length; c++) {
      const { label } = columns[c];
      const cell = row.cells[c];
      // If the cell's display value is empty (due to hideGroupAmounts or similar),
      // export empty string instead of the rawValue
      let cellValue: unknown;
      if (cell.value === '' && row.isGroup) {
        cellValue = '';
      } else {
        cellValue = getValueFromCell(cell, displayPrecision);
      }
      rowObj[label] = cellValue;
    }

    exportObject.rows.push(rowObj);
  }

  /**
   * Set filter map
   */
  for (const { fieldname } of report.filters) {
    const value = report.get(fieldname);
    if (getIsNullOrUndef(value)) {
      continue;
    }

    exportObject.filters[fieldname] = String(value);
  }

  /**
   * Metadata
   */
  exportObject.timestamp = new Date().toISOString();
  exportObject.reportName = report.reportName;
  exportObject.softwareName = PRODUCT_NAME;
  exportObject.softwareVersion = report.fyo.store.appVersion;

  return JSON.stringify(exportObject);
}

/**
 * Rows for the Excel sheet: a title block (report, company, filters), a blank
 * row, the column labels, then the rows. Amounts stay numbers so they can be
 * summed in Excel; codes such as GSTINs and HSNs stay text.
 */
export function getXlsxMatrix(
  report: Report,
  reportData = report.reportData
): (string | number | null)[][] {
  const displayPrecision =
    (report.fyo.singles.SystemSettings?.displayPrecision as number) ?? 2;
  const companyName =
    (report.fyo.singles.AccountingSettings?.companyName as string) ?? '';

  const matrix: (string | number | null)[][] = [
    [report.title ?? report.reportName],
  ];
  if (companyName) {
    matrix.push([companyName]);
  }

  for (const filter of report.filters) {
    const value = report.get(filter.fieldname);
    if (getIsNullOrUndef(value) || value === '') {
      continue;
    }

    const shown =
      (value as unknown) instanceof Date
        ? (value as unknown as Date).toISOString().slice(0, 10)
        : typeof value === 'boolean'
        ? value
          ? t`Yes`
          : t`No`
        : String(value);
    matrix.push([`${filter.label ?? filter.fieldname}: ${shown}`]);
  }

  matrix.push([]);
  matrix.push(report.columns.map((c) => c.label ?? c.fieldname));
  for (const row of reportData) {
    if (row.isEmpty) {
      matrix.push([]);
      continue;
    }

    matrix.push(
      row.cells.map((cell, c) => {
        if (cell.value === '' && row.isGroup) {
          return null;
        }

        return getXlsxCellValue(
          cell,
          displayPrecision,
          report.columns[c]?.fieldtype
        );
      })
    );
  }

  return matrix;
}

const NUMERIC_FIELDTYPES = ['Currency', 'Float', 'Int'];

function getXlsxCellValue(
  cell: ReportCell,
  displayPrecision: number,
  fieldtype?: string
): string | number | null {
  const rawValue = cell.rawValue;
  // Some reports carry exact amounts as decimal strings
  if (
    typeof rawValue === 'string' &&
    fieldtype &&
    NUMERIC_FIELDTYPES.includes(fieldtype) &&
    /^-?\d+(\.\d+)?$/.test(rawValue.trim())
  ) {
    return Number(Number(rawValue).toFixed(displayPrecision));
  }

  if (getIsNullOrUndef(rawValue)) {
    return cell.value ?? null;
  }

  if (rawValue instanceof Date) {
    return rawValue.toISOString().slice(0, 10);
  }

  if (typeof rawValue === 'number') {
    return Number(rawValue.toFixed(displayPrecision));
  }

  if (typeof rawValue === 'boolean') {
    return rawValue ? t`Yes` : t`No`;
  }

  // Keep the account tree's indentation visible in the first column
  const text = String(rawValue);
  return cell.indent ? `${'    '.repeat(cell.indent)}${text}` : text;
}

export async function getXlsxData(
  report: Report,
  reportData = report.reportData
): Promise<Uint8Array> {
  return await generateXLSX([
    {
      name: report.title ?? report.reportName,
      rows: getXlsxMatrix(report, reportData),
    },
  ]);
}

export function getCsvData(
  report: Report,
  reportData = report.reportData
): string {
  const csvMatrix = convertReportToCSVMatrix(report, reportData);
  return generateCSV(guardFormulas(csvMatrix));
}

function convertReportToCSVMatrix(
  report: Report,
  reportData: Report['reportData']
): unknown[][] {
  const displayPrecision =
    (report.fyo.singles.SystemSettings?.displayPrecision as number) ?? 2;
  const columns = report.columns;

  const csvdata: unknown[][] = [];
  csvdata.push(columns.map((c) => c.label));
  for (const row of reportData) {
    if (row.isEmpty) {
      csvdata.push(Array(row.cells.length).fill(''));
      continue;
    }

    const csvrow: unknown[] = [];
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c];
      // If the cell's display value is empty (due to hideGroupAmounts or similar),
      // export empty string instead of the rawValue
      if (cell.value === '' && row.isGroup) {
        csvrow.push('');
      } else {
        csvrow.push(getValueFromCell(cell, displayPrecision));
      }
    }

    csvdata.push(csvrow);
  }

  return csvdata;
}

function getValueFromCell(cell: ReportCell, displayPrecision: number) {
  const rawValue = cell.rawValue;

  if (rawValue instanceof Date) {
    return rawValue.toISOString();
  }

  if (typeof rawValue === 'number') {
    const value = rawValue.toFixed(displayPrecision);

    /**
     * remove insignificant zeroes
     */
    if (value.endsWith('0'.repeat(displayPrecision))) {
      return value.slice(0, -displayPrecision - 1);
    }

    return value;
  }

  if (getIsNullOrUndef(cell)) {
    return '';
  }

  return rawValue;
}

export async function saveExportData(
  data: string | Uint8Array,
  filePath: string,
  message?: string
) {
  await ipc.saveData(data, filePath);
  message ??= t`Export Successful`;
  const { showExportInFolder } = await import('src/utils/ui');
  showExportInFolder(message, filePath);
}
