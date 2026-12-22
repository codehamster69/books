import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import {
  ChallanDetails,
  getChallanByBill,
} from 'models/regionalModels/in/TdsChallan';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  getPanFromGstin,
  getPayeeKind,
  getSectionLabel,
  getTdsSection,
  getTdsSectionOptions,
  isValidPan,
} from 'regional/in/tds-rules';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportData, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { localDay } from 'utils/localDay';

export interface TdsDeduction {
  bill: string;
  /** `YYYY-MM-DD` */
  date: string;
  party: string;
  pan: string;
  sectionId: string;
  /** Section of the Act in force on the bill date */
  section: string;
  paymentCode: string;
  billValue: Money;
  taxedValue: Money;
  rate: number;
  tds: Money;
  /** The challan that paid it, if any */
  challan?: ChallanDetails;
}

/**
 * Every TDS deduction on posted purchase bills in a period: the deductee
 * details a quarterly TDS statement (Form 140, earlier 26Q) needs.
 */
export async function getTdsDeductions(
  fyo: Fyo,
  fromDate: string,
  toDate: string,
  sectionId?: string
): Promise<TdsDeduction[]> {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields: [
      'name',
      'date',
      'party',
      'tdsSection',
      'tdsBillValue',
      'tdsBase',
      'tdsRate',
      'tdsAmount',
    ],
    filters: {
      submitted: true,
      cancelled: false,
      date: [
        '>=',
        fromDate,
        '<',
        DateTime.fromISO(toDate).plus({ days: 1 }).toISODate(),
      ],
      ...(sectionId ? { tdsSection: sectionId } : {}),
    },
    orderBy: 'date',
    order: 'asc',
  });

  const deducted = rows.filter(
    (row) => !fyo.pesa((row.tdsAmount as string) || 0).isZero()
  );
  const parties = [...new Set(deducted.map((row) => row.party as string))];
  const pans = new Map<string, string>();
  if (parties.length) {
    for (const party of await fyo.db.getAllRaw(ModelNameEnum.Party, {
      fields: ['name', 'pan', 'gstin'],
      filters: { name: ['in', parties] },
    })) {
      const pan = String(party.pan ?? '').toUpperCase();
      pans.set(
        party.name as string,
        pan || getPanFromGstin(String(party.gstin ?? ''))
      );
    }
  }

  const challans = await getChallanByBill(fyo);
  const deductions: TdsDeduction[] = [];
  for (const row of deducted) {
    const date = localDay(row.date);
    const id = row.tdsSection as string;
    const section = getTdsSection(id, date);
    const pan = pans.get(row.party as string) ?? '';
    const kind = isValidPan(pan) ? getPayeeKind(pan) : 'other';
    deductions.push({
      bill: row.name as string,
      date,
      party: row.party as string,
      pan,
      sectionId: id,
      section: section ? getSectionLabel(section, date) : id,
      paymentCode: section?.paymentCodes[kind] ?? '',
      billValue: fyo.pesa((row.tdsBillValue as string) || 0),
      taxedValue: fyo.pesa((row.tdsBase as string) || 0),
      rate: Number(row.tdsRate ?? 0),
      tds: fyo.pesa((row.tdsAmount as string) || 0),
      challan: challans.get(row.name as string),
    });
  }
  return deductions;
}

export class TdsDeductions extends Report {
  static get title(): string {
    return t`TDS Deductions`;
  }

  static reportName = 'tds-deductions';

  fromDate?: string;
  toDate?: string;
  tdsSection?: string;
  loading = false;
  deductions: TdsDeduction[] = [];

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    fyo.doc.observer.on(`submit:${ModelNameEnum.PurchaseInvoice}`, refresh);
    fyo.doc.observer.on(`cancel:${ModelNameEnum.PurchaseInvoice}`, refresh);
  }

  setDefaultFilters() {
    // The quarter before this one, as statements are filed after it ends.
    const lastQuarter = DateTime.local().minus({ months: 3 });
    this.fromDate ??= lastQuarter.startOf('quarter').toISODate();
    this.toDate ??= lastQuarter.endOf('quarter').toISODate();
  }

  async setReportData(): Promise<void> {
    this.loading = true;
    this.deductions = await getTdsDeductions(
      this.fyo,
      this.fromDate!,
      this.toDate!,
      this.tdsSection || undefined
    );
    this.reportData = this.getRows(this.deductions);
    this.loading = false;
  }

  getRows(deductions: TdsDeduction[]): ReportData {
    const text = (value: string, width = 1) => ({
      align: 'left' as const,
      rawValue: value,
      value,
      width,
    });
    const money = (value: Money) => ({
      align: 'right' as const,
      rawValue: value.float,
      value: this.fyo.format(value, 'Currency'),
      width: 1,
    });

    const rows: ReportRow[] = deductions.map((row) => ({
      cells: [
        text(this.fyo.format(DateTime.fromISO(row.date).toJSDate(), 'Date')),
        text(row.bill),
        text(row.party, 1.5),
        text(row.pan || t`No PAN`),
        text(row.section),
        text(row.paymentCode, 0.7),
        money(row.billValue),
        money(row.taxedValue),
        { ...text(`${row.rate}%`, 0.6), align: 'right' as const },
        money(row.tds),
        text(
          row.challan
            ? `${row.challan.bsrCode} / ${row.challan.challanNumber}`
            : t`Not paid`
        ),
      ],
      document: {
        schemaName: ModelNameEnum.PurchaseInvoice,
        name: row.bill,
      },
    }));

    const zero = this.fyo.pesa(0);
    const sum = (pick: (row: TdsDeduction) => Money) =>
      deductions.reduce((total, row) => total.add(pick(row)), zero);
    rows.push({
      cells: [
        { ...text(t`Total`), bold: true },
        text(''),
        text('', 1.5),
        text(''),
        text(''),
        text('', 0.7),
        { ...money(sum((row) => row.billValue)), bold: true },
        { ...money(sum((row) => row.taxedValue)), bold: true },
        text('', 0.6),
        { ...money(sum((row) => row.tds)), bold: true },
        text(''),
      ],
    });
    return rows;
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
        fieldtype: 'Select',
        label: t`TDS Section`,
        placeholder: t`TDS Section`,
        fieldname: 'tdsSection',
        options: [
          { value: '', label: t`All sections` },
          ...getTdsSectionOptions(),
        ],
      },
    ];
  }

  getColumns(): ColumnField[] {
    return [
      { label: t`Date`, fieldname: 'date', fieldtype: 'Date', width: 1 },
      { label: t`Bill`, fieldname: 'bill', fieldtype: 'Data', width: 1 },
      { label: t`Party`, fieldname: 'party', fieldtype: 'Data', width: 1.5 },
      { label: t`PAN`, fieldname: 'pan', fieldtype: 'Data', width: 1 },
      { label: t`Section`, fieldname: 'section', fieldtype: 'Data', width: 1 },
      {
        label: t`Code`,
        fieldname: 'paymentCode',
        fieldtype: 'Data',
        width: 0.7,
      },
      {
        label: t`Bill Value`,
        fieldname: 'billValue',
        fieldtype: 'Currency',
        width: 1,
      },
      {
        label: t`Taxed Value`,
        fieldname: 'taxedValue',
        fieldtype: 'Currency',
        width: 1,
      },
      { label: t`Rate`, fieldname: 'rate', fieldtype: 'Data', width: 0.6 },
      { label: t`TDS`, fieldname: 'tds', fieldtype: 'Currency', width: 1 },
      {
        label: t`BSR / Challan`,
        fieldname: 'challan',
        fieldtype: 'Data',
        width: 1,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }
}
