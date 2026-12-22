import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getStateCode } from 'regional/in/gst-rules';
import { isZeroRated } from 'regional/in/gstSupply';
import {
  getImportIgst,
  getItcReversals,
  ImportIgst,
  isPermanentReversal,
  ItcReversalRow,
} from 'regional/in/itc';
import { Report } from 'reports/Report';
import { ColumnField, ReportData } from 'reports/types';
import { Field } from 'schemas/types';
import { saveExportData } from '../commonExporter';
import { GSTR1 } from './GSTR1';
import { GSTR2 } from './GSTR2';
import { BaseGSTR } from './BaseGSTR';
import { getGstr1Lines, Gstr1Line, loadItems } from './gstr1Json';
import { GSTRRow } from './types';

export interface TaxHeads {
  igst: Money;
  cgst: Money;
  sgst: Money;
}

export interface TaxedTotals extends TaxHeads {
  taxable: Money;
}

export interface GSTR3BData {
  /** 3.1(a) outward taxable supplies other than zero rated, nil and exempt */
  outward: TaxedTotals;
  /** 3.1(b) exports and supplies to SEZ units, with or without IGST */
  zeroRated: TaxedTotals;
  /** 3.1(c) nil rated and exempted outward supplies (taxable value) */
  nilExempt: Money;
  /** 3.1(d) purchases under reverse charge: this tax is paid in cash */
  reverseCharge: TaxedTotals;
  /** 3.1(e) non-GST outward supplies (taxable value) */
  nonGst: Money;
  /** 3.2 inter-state supplies to unregistered persons, by place of supply */
  interStateUnregistered: { place: string; taxable: Money; igst: Money }[];
  /** 3.2 inter-state supplies to composition dealers, by place of supply */
  interStateComposition: { place: string; taxable: Money; igst: Money }[];
  /** 4(A)(1) IGST paid to customs on bills of entry */
  itcImportGoods: TaxHeads;
  /** 4(A)(2) input tax credit on services from abroad */
  itcImportServices: TaxHeads;
  /** 4(A)(3) input tax credit on other purchases under reverse charge */
  itcReverseCharge: TaxHeads;
  /** 4(A)(5) input tax credit from registered suppliers, all other ITC */
  itc: TaxHeads;
  /** 4(B)(1) credit that can never be claimed; it is in 4(A) as well */
  itcNotAllowed: TaxHeads;
  /** 4(B)(2) credit given back that can be claimed again later */
  itcReversed: TaxHeads;
  /** 4(D)(1) credit claimed again; it is in 4(A)(5) as well */
  itcReclaimed: TaxHeads;
  /** 4(C) = 4(A) - 4(B) */
  itcNet: TaxHeads;
  /**
   * tax on outward supplies less the net ITC, per head, before cross-utilisation;
   * the reverse charge tax is owed on top of it
   */
  net: TaxHeads;
}

interface Source {
  row: GSTRRow;
  gstType?: string;
  lines: Gstr1Line[];
  /** For purchases, per line: credit can't be claimed */
  blocked?: boolean[];
}

function addHeads<T extends TaxHeads>(into: T, from: TaxHeads): T {
  into.igst = into.igst.add(from.igst);
  into.cgst = into.cgst.add(from.cgst);
  into.sgst = into.sgst.add(from.sgst);
  return into;
}

function addLine(into: TaxedTotals, line: Gstr1Line) {
  into.taxable = into.taxable.add(line.taxable);
  addHeads(into, line);
}

type PlaceTotals = Map<string, { taxable: Money; igst: Money }>;

const byPlace = (totals: PlaceTotals) =>
  [...totals]
    .map(([place, total]) => ({ place, ...total }))
    .sort((a, b) => a.place.localeCompare(b.place));

/**
 * Builds GSTR-3B from the invoice lines GSTR-1 uses, so both returns agree:
 * values are after discounts and in company currency, and an invoice with
 * taxable and exempt items counts in both rows. Return invoices carry
 * negative amounts, so credit and debit notes net off.
 */
export function summarizeGSTR3B(
  fyo: Fyo,
  sales: Source[],
  purchases: Source[],
  imports: ImportIgst[] = [],
  reversals: ItcReversalRow[] = []
): GSTR3BData {
  const zero = () => fyo.pesa(0);
  const noTax = () => ({ igst: zero(), cgst: zero(), sgst: zero() });
  const data: GSTR3BData = {
    outward: { taxable: zero(), ...noTax() },
    zeroRated: { taxable: zero(), ...noTax() },
    reverseCharge: { taxable: zero(), ...noTax() },
    nilExempt: zero(),
    nonGst: zero(),
    interStateUnregistered: [],
    interStateComposition: [],
    itcImportGoods: noTax(),
    itcImportServices: noTax(),
    itcReverseCharge: noTax(),
    itc: noTax(),
    itcNotAllowed: noTax(),
    itcReversed: noTax(),
    itcReclaimed: noTax(),
    itcNet: noTax(),
    net: noTax(),
  };

  const unregistered: PlaceTotals = new Map();
  const composition: PlaceTotals = new Map();
  for (const { row, gstType, lines } of sales) {
    for (const line of lines) {
      if (line.kind === 'nonGst') {
        data.nonGst = data.nonGst.add(line.taxable);
        continue;
      }
      if (isZeroRated(row.supplyType)) {
        addLine(data.zeroRated, line);
        continue;
      }
      if (line.kind !== 'taxable') {
        data.nilExempt = data.nilExempt.add(line.taxable);
        continue;
      }
      addLine(data.outward, line);

      const places = !row.gstin
        ? unregistered
        : gstType === 'Registered Composition'
        ? composition
        : undefined;
      if (places && !row.inState && row.place) {
        const entry = places.get(row.place) ?? {
          taxable: zero(),
          igst: zero(),
        };
        entry.taxable = entry.taxable.add(line.taxable);
        entry.igst = entry.igst.add(line.igst);
        places.set(row.place, entry);
      }
    }
  }
  data.interStateUnregistered = byPlace(unregistered);
  data.interStateComposition = byPlace(composition);

  for (const { row, gstType, lines, blocked } of purchases) {
    for (const [index, line] of lines.entries()) {
      if (line.kind !== 'taxable') {
        continue;
      }
      if (blocked?.[index] && (row.gstin || row.reverseCharge === 'Y')) {
        addHeads(data.itcNotAllowed, line);
      }
      if (row.reverseCharge === 'Y') {
        addLine(data.reverseCharge, line);
        addHeads(
          gstType === 'Overseas'
            ? data.itcImportServices
            : data.itcReverseCharge,
          line
        );
      } else if (row.gstin) {
        // Otherwise credit needs tax charged by a registered supplier.
        addHeads(data.itc, line);
      }
    }
  }

  for (const { igst, blocked } of imports) {
    addHeads(data.itcImportGoods, { ...noTax(), igst });
    if (blocked) {
      addHeads(data.itcNotAllowed, { ...noTax(), igst });
    }
  }
  for (const row of reversals) {
    if (row.type === 'Reclaim') {
      addHeads(data.itc, row);
      addHeads(data.itcReclaimed, row);
    } else {
      addHeads(
        isPermanentReversal(row.reason) ? data.itcNotAllowed : data.itcReversed,
        row
      );
    }
  }

  for (const head of ['igst', 'cgst', 'sgst'] as const) {
    data.itcNet[head] = data.itc[head]
      .add(data.itcImportGoods[head])
      .add(data.itcImportServices[head])
      .add(data.itcReverseCharge[head])
      .sub(data.itcNotAllowed[head])
      .sub(data.itcReversed[head]);
    data.net[head] = data.outward[head]
      .add(data.zeroRated[head])
      .sub(data.itcNet[head]);
  }
  return data;
}

async function loadSources(
  report: BaseGSTR,
  fromDate: string,
  toDate: string,
  gstin: string | null
): Promise<Source[]> {
  report.fromDate = fromDate;
  report.toDate = toDate;
  const docs = await report.loadInvoiceDocs();
  const items = await loadItems(
    report.fyo,
    docs.flatMap((doc) => (doc.items ?? []).map((item) => item.item ?? ''))
  );
  const sources: Source[] = [];
  for (const doc of docs) {
    sources.push({
      row: report.getGstrRowFromDoc(doc, gstin),
      gstType: report._partyMap.get(doc.party!)?.gstType,
      lines: await getGstr1Lines(report.fyo, doc, items),
      blocked: (doc.items ?? []).map((item) => !!item.get('blockedCredit')),
    });
  }
  return sources;
}

export async function getGSTR3BData(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<GSTR3BData> {
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null;
  const sales = await loadSources(new GSTR1(fyo), fromDate, toDate, gstin);
  const purchases = await loadSources(new GSTR2(fyo), fromDate, toDate, gstin);
  return summarizeGSTR3B(
    fyo,
    sales,
    purchases,
    await getImportIgst(fyo, fromDate, toDate),
    await getItcReversals(fyo, fromDate, toDate)
  );
}

const amount = (money: Money) => Number(money.round(2));

/** GSTR-3B JSON in the field layout of the GSTN offline utility. */
export function getGSTR3BJson(
  data: GSTR3BData,
  gstin: string,
  toDate: string
): string {
  const stateCode = (place: string) => getStateCode(place) ?? place;
  const taxes = (heads: TaxHeads) => ({
    iamt: amount(heads.igst),
    camt: amount(heads.cgst),
    samt: amount(heads.sgst),
    csamt: 0,
  });
  const detail = (totals: TaxedTotals) => ({
    txval: amount(totals.taxable),
    ...taxes(totals),
  });
  const places = (rows: GSTR3BData['interStateUnregistered']) =>
    rows.map((row) => ({
      pos: stateCode(row.place),
      txval: amount(row.taxable),
      iamt: amount(row.igst),
    }));
  return JSON.stringify({
    gstin,
    ret_period: DateTime.fromISO(toDate).toFormat('MMyyyy'),
    sup_details: {
      osup_det: detail(data.outward),
      osup_zero: detail(data.zeroRated),
      osup_nil_exmp: { txval: amount(data.nilExempt) },
      isup_rev: detail(data.reverseCharge),
      osup_nongst: { txval: amount(data.nonGst) },
    },
    inter_sup: {
      unreg_details: places(data.interStateUnregistered),
      comp_details: places(data.interStateComposition),
      uin_details: [],
    },
    itc_elg: {
      itc_avl: [
        { ty: 'OTH', ...taxes(data.itc) },
        { ty: 'IMPG', ...taxes(data.itcImportGoods) },
        { ty: 'IMPS', ...taxes(data.itcImportServices) },
        { ty: 'ISRC', ...taxes(data.itcReverseCharge) },
      ],
      itc_rev: [
        { ty: 'RUL', ...taxes(data.itcNotAllowed) },
        { ty: 'OTH', ...taxes(data.itcReversed) },
      ],
      itc_net: taxes(data.itcNet),
      itc_inelg: [{ ty: 'RUL', ...taxes(data.itcReclaimed) }],
    },
  });
}

export class GSTR3B extends Report {
  static get title(): string {
    return 'GSTR3B';
  }

  static reportName = 'gstr-3b';

  fromDate?: string;
  toDate?: string;
  loading = false;
  data?: GSTR3BData;

  setDefaultFilters() {
    const lastMonth = DateTime.local().minus({ months: 1 });
    this.fromDate ??= lastMonth.startOf('month').toISODate();
    this.toDate ??= lastMonth.endOf('month').toISODate();
  }

  async setReportData(): Promise<void> {
    this.loading = true;
    this.data = await getGSTR3BData(this.fyo, this.fromDate!, this.toDate!);
    this.reportData = this.getRows(this.data);
    this.loading = false;
  }

  getRows(data: GSTR3BData): ReportData {
    const lines: [string, string, Partial<TaxedTotals>][] = [
      ['3.1(a)', t`Outward taxable supplies`, data.outward],
      ['3.1(b)', t`Exports and supplies to SEZ`, data.zeroRated],
      [
        '3.1(c)',
        t`Nil rated and exempted supplies`,
        { taxable: data.nilExempt },
      ],
      ['3.1(d)', t`Purchases under reverse charge`, data.reverseCharge],
      ['3.1(e)', t`Non-GST supplies`, { taxable: data.nonGst }],
      ...data.interStateUnregistered.map(
        (row) =>
          ['3.2', t`Unregistered persons, ${row.place}`, row] as [
            string,
            string,
            Partial<TaxedTotals>
          ]
      ),
      ...data.interStateComposition.map(
        (row) =>
          ['3.2', t`Composition dealers, ${row.place}`, row] as [
            string,
            string,
            Partial<TaxedTotals>
          ]
      ),
      ['4(A)(1)', t`Input tax credit, import of goods`, data.itcImportGoods],
      [
        '4(A)(2)',
        t`Input tax credit, import of services`,
        data.itcImportServices,
      ],
      ['4(A)(3)', t`Input tax credit, reverse charge`, data.itcReverseCharge],
      ['4(A)(5)', t`Input tax credit, all other`, data.itc],
      ['4(B)(1)', t`Credit that can't be claimed`, data.itcNotAllowed],
      ['4(B)(2)', t`Credit given back for now`, data.itcReversed],
      ['4(C)', t`Net input tax credit`, data.itcNet],
      ['4(D)(1)', t`Credit claimed again, part of 4(A)(5)`, data.itcReclaimed],
      ['', t`Net tax before set-off`, data.net],
      [
        '',
        t`Reverse charge tax to pay in cash`,
        { ...data.reverseCharge, taxable: undefined },
      ],
    ];
    const money = (value?: Money) => ({
      align: 'right' as const,
      rawValue: value ? value.float : undefined,
      value: value ? this.fyo.format(value, 'Currency') : '',
      width: 1,
    });
    return lines.map(([section, description, totals]) => ({
      cells: [
        { align: 'left', rawValue: section, value: section, width: 0.6 },
        { align: 'left', rawValue: description, value: description, width: 2 },
        money(totals.taxable),
        money(totals.igst),
        money(totals.cgst),
        money(totals.sgst),
      ],
    }));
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
    ];
  }

  getColumns(): ColumnField[] {
    return [
      {
        label: t`Section`,
        fieldname: 'section',
        fieldtype: 'Data',
        width: 0.6,
      },
      {
        label: t`Description`,
        fieldname: 'description',
        fieldtype: 'Data',
        width: 2,
      },
      { label: t`Taxable Value`, fieldname: 'taxable', fieldtype: 'Currency' },
      { label: t`Integrated Tax`, fieldname: 'igst', fieldtype: 'Currency' },
      { label: t`Central Tax`, fieldname: 'cgst', fieldtype: 'Currency' },
      { label: t`State Tax`, fieldname: 'sgst', fieldtype: 'Currency' },
    ];
  }

  getActions(): Action[] {
    return [
      {
        group: t`Export`,
        label: 'JSON',
        type: 'primary',
        action: async () => {
          const gstin = (await this.fyo.getValue(
            ModelNameEnum.AccountingSettings,
            'gstin'
          )) as string | null;
          const { getSavePath } = await import('src/utils/ui');
          const { showToast } = await import('src/utils/interactive');
          if (!gstin) {
            showToast({
              type: 'error',
              message: t`Please set GSTIN in General Settings.`,
            });
            return;
          }
          const { confirmGstErrors } = await import('./gstExporter');
          if (
            !(await confirmGstErrors(this.fyo, this.fromDate!, this.toDate!))
          ) {
            return;
          }
          const { filePath, canceled } = await getSavePath(
            GSTR3B.reportName,
            'json'
          );
          if (canceled || !filePath) {
            return;
          }
          const data =
            this.data ??
            (await getGSTR3BData(this.fyo, this.fromDate!, this.toDate!));
          await saveExportData(
            getGSTR3BJson(data, gstin, this.toDate!),
            filePath
          );
        },
      },
    ];
  }
}
