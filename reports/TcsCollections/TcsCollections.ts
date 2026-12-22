import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getTcsSection, getTcsSectionOptions } from 'regional/in/tcs-rules';
import { getPanFromGstin } from 'regional/in/tds-rules';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportData, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { localDay } from 'utils/localDay';

export interface TcsCollection {
  bill: string;
  /** `YYYY-MM-DD` */
  date: string;
  party: string;
  pan: string;
  sectionId: string;
  goods: string;
  /** Form 143 collection code */
  collectionCode: string;
  /** Section of the 2025 Act, e.g. 394(1) Table Sl. 4 */
  section: string;
  value: Money;
  rate: number;
  tcs: Money;
}

/**
 * Every TCS collection on posted sales bills in a period (returns show as
 * negative): the collectee details a quarterly TCS statement (Form 143,
 * earlier 27EQ) needs.
 */
export async function getTcsCollections(
  fyo: Fyo,
  fromDate: string,
  toDate: string,
  sectionId?: string
): Promise<TcsCollection[]> {
  if (!fyo.getField(ModelNameEnum.SalesInvoice, 'tcsAmount')) {
    return [];
  }
  const rows = await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields: [
      'name',
      'date',
      'party',
      'tcsSection',
      'tcsBase',
      'tcsRate',
      'tcsAmount',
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
      ...(sectionId ? { tcsSection: sectionId } : {}),
    },
    orderBy: 'date',
    order: 'asc',
  });
  const collected = rows.filter(
    (row) => !fyo.pesa((row.tcsAmount as string) || 0).isZero()
  );
  const parties = [...new Set(collected.map((row) => row.party as string))];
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

  return collected.map((row) => {
    const date = localDay(row.date);
    const id = row.tcsSection as string;
    const section = getTcsSection(id, date);
    return {
      bill: row.name as string,
      date,
      party: row.party as string,
      pan: pans.get(row.party as string) ?? '',
      sectionId: id,
      goods: section?.label ?? id,
      collectionCode: section?.collectionCode ?? '',
      section: section?.newSection ?? '',
      value: fyo.pesa((row.tcsBase as string) || 0),
      rate: Number(row.tcsRate ?? 0),
      tcs: fyo.pesa((row.tcsAmount as string) || 0),
    };
  });
}

export class TcsCollections extends Report {
  static get title(): string {
    return t`TCS Collections`;
  }

  static reportName = 'tcs-collections';

  fromDate?: string;
  toDate?: string;
  tcsSection?: string;
  loading = false;
  collections: TcsCollection[] = [];

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    fyo.doc.observer.on(`submit:${ModelNameEnum.SalesInvoice}`, refresh);
    fyo.doc.observer.on(`cancel:${ModelNameEnum.SalesInvoice}`, refresh);
  }

  setDefaultFilters() {
    // The quarter before this one, as statements are filed after it ends.
    const lastQuarter = DateTime.local().minus({ months: 3 });
    this.fromDate ??= lastQuarter.startOf('quarter').toISODate();
    this.toDate ??= lastQuarter.endOf('quarter').toISODate();
  }

  async setReportData(): Promise<void> {
    this.loading = true;
    this.collections = await getTcsCollections(
      this.fyo,
      this.fromDate!,
      this.toDate!,
      this.tcsSection || undefined
    );
    this.reportData = this.getRows(this.collections);
    this.loading = false;
  }

  getRows(collections: TcsCollection[]): ReportData {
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
      color: value.isNegative() ? ('red' as const) : undefined,
    });

    const rows: ReportRow[] = collections.map((row) => ({
      cells: [
        text(this.fyo.format(DateTime.fromISO(row.date).toJSDate(), 'Date')),
        text(row.bill),
        text(row.party, 1.5),
        text(row.pan || t`No PAN`),
        text(row.goods, 2),
        text(row.collectionCode, 0.7),
        money(row.value),
        { ...text(`${row.rate}%`, 0.6), align: 'right' as const },
        money(row.tcs),
      ],
      document: { schemaName: ModelNameEnum.SalesInvoice, name: row.bill },
    }));

    const zero = this.fyo.pesa(0);
    const sum = (pick: (row: TcsCollection) => Money) =>
      collections.reduce((total, row) => total.add(pick(row)), zero);
    rows.push({
      cells: [
        { ...text(t`Total`), bold: true },
        text(''),
        text('', 1.5),
        text(''),
        text('', 2),
        text('', 0.7),
        { ...money(sum((row) => row.value)), bold: true },
        text('', 0.6),
        { ...money(sum((row) => row.tcs)), bold: true },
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
        label: t`TCS Goods`,
        placeholder: t`TCS Goods`,
        fieldname: 'tcsSection',
        options: [
          { value: '', label: t`All goods` },
          ...getTcsSectionOptions(),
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
      { label: t`Goods`, fieldname: 'goods', fieldtype: 'Data', width: 2 },
      {
        label: t`Code`,
        fieldname: 'collectionCode',
        fieldtype: 'Data',
        width: 0.7,
      },
      {
        label: t`Value`,
        fieldname: 'value',
        fieldtype: 'Currency',
        width: 1,
      },
      { label: t`Rate`, fieldname: 'rate', fieldtype: 'Data', width: 0.6 },
      { label: t`TCS`, fieldname: 'tcs', fieldtype: 'Currency', width: 1 },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }
}
