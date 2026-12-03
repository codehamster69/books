import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getStateCode } from 'regional/in/gst-rules';
import { Report } from 'reports/Report';
import { ColumnField, ReportData } from 'reports/types';
import { Field } from 'schemas/types';
import { saveExportData } from '../commonExporter';
import { GSTR1 } from './GSTR1';
import { GSTR2 } from './GSTR2';
import { BaseGSTR } from './BaseGSTR';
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
  /** 3.1(c) nil rated and exempted outward supplies (taxable value) */
  nilExempt: Money;
  /** 3.1(e) non-GST outward supplies (taxable value) */
  nonGst: Money;
  /** 3.2 inter-state supplies to unregistered persons, by place of supply */
  interStateUnregistered: { place: string; taxable: Money; igst: Money }[];
  /** 4(A)(5) input tax credit from registered suppliers, all other ITC */
  itc: TaxHeads;
  /** tax on outward supplies less ITC, per head, before cross-utilisation */
  net: TaxHeads;
}

interface Source {
  doc: Invoice;
  row: GSTRRow;
}

const headAccounts = { igst: 'IGST', cgst: 'CGST', sgst: 'SGST' } as const;

function taxHeads(fyo: Fyo, doc: Invoice): TaxHeads {
  const heads: TaxHeads = {
    igst: fyo.pesa(0),
    cgst: fyo.pesa(0),
    sgst: fyo.pesa(0),
  };
  for (const tax of doc.taxes ?? []) {
    for (const [head, account] of Object.entries(headAccounts)) {
      if (tax.account === account && tax.amount) {
        heads[head as keyof TaxHeads] = heads[head as keyof TaxHeads].add(
          tax.amount
        );
      }
    }
  }
  return heads;
}

function addHeads<T extends TaxHeads>(into: T, from: TaxHeads): T {
  into.igst = into.igst.add(from.igst);
  into.cgst = into.cgst.add(from.cgst);
  into.sgst = into.sgst.add(from.sgst);
  return into;
}

/**
 * Builds GSTR-3B from the same invoice rows GSTR-1 and GSTR-2 use, summing the
 * invoices' exact Money values (the GSTR rows hold floats for display only).
 * Return invoices carry negative amounts, so credit and debit notes net off.
 */
export function summarizeGSTR3B(
  fyo: Fyo,
  sales: Source[],
  purchases: Source[]
): GSTR3BData {
  const zero = () => fyo.pesa(0);
  const data: GSTR3BData = {
    outward: { taxable: zero(), igst: zero(), cgst: zero(), sgst: zero() },
    nilExempt: zero(),
    nonGst: zero(),
    interStateUnregistered: [],
    itc: { igst: zero(), cgst: zero(), sgst: zero() },
    net: { igst: zero(), cgst: zero(), sgst: zero() },
  };

  const interState = new Map<string, { taxable: Money; igst: Money }>();
  for (const { doc, row } of sales) {
    const taxable = doc.netTotal ?? zero();
    if (row.nonGST) {
      data.nonGst = data.nonGst.add(taxable);
      continue;
    }
    // Same rule as GSTR-1's nil-rated section: no GST rate on the invoice.
    if (row.nilRated || row.exempt || row.rate === 0) {
      data.nilExempt = data.nilExempt.add(taxable);
      continue;
    }

    const heads = taxHeads(fyo, doc);
    data.outward.taxable = data.outward.taxable.add(taxable);
    addHeads(data.outward, heads);

    if (!row.gstin && !row.inState && row.place) {
      const entry = interState.get(row.place) ?? {
        taxable: zero(),
        igst: zero(),
      };
      entry.taxable = entry.taxable.add(taxable);
      entry.igst = entry.igst.add(heads.igst);
      interState.set(row.place, entry);
    }
  }
  data.interStateUnregistered = [...interState]
    .map(([place, totals]) => ({ place, ...totals }))
    .sort((a, b) => a.place.localeCompare(b.place));

  for (const { doc, row } of purchases) {
    // Credit is available only on tax charged by a registered supplier.
    if (!row.gstin || row.nonGST) {
      continue;
    }
    addHeads(data.itc, taxHeads(fyo, doc));
  }

  for (const head of Object.keys(headAccounts) as (keyof TaxHeads)[]) {
    data.net[head] = data.outward[head].sub(data.itc[head]);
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
  return docs.map((doc) => ({
    doc,
    row: report.getGstrRowFromDoc(doc, gstin),
  }));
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
  return summarizeGSTR3B(fyo, sales, purchases);
}

const amount = (money: Money) => Number(money.round(2));

/** GSTR-3B JSON in the field layout of the GSTN offline utility. */
export function getGSTR3BJson(
  data: GSTR3BData,
  gstin: string,
  toDate: string
): string {
  const stateCode = (place: string) => getStateCode(place) ?? place;
  const zeroDetail = { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
  return JSON.stringify({
    gstin,
    ret_period: DateTime.fromISO(toDate).toFormat('MMyyyy'),
    sup_details: {
      osup_det: {
        txval: amount(data.outward.taxable),
        iamt: amount(data.outward.igst),
        camt: amount(data.outward.cgst),
        samt: amount(data.outward.sgst),
        csamt: 0,
      },
      osup_zero: { ...zeroDetail },
      osup_nil_exmp: { txval: amount(data.nilExempt) },
      isup_rev: { ...zeroDetail },
      osup_nongst: { txval: amount(data.nonGst) },
    },
    inter_sup: {
      unreg_details: data.interStateUnregistered.map((row) => ({
        pos: stateCode(row.place),
        txval: amount(row.taxable),
        iamt: amount(row.igst),
      })),
      comp_details: [],
      uin_details: [],
    },
    itc_elg: {
      itc_avl: [
        {
          ty: 'OTH',
          iamt: amount(data.itc.igst),
          camt: amount(data.itc.cgst),
          samt: amount(data.itc.sgst),
          csamt: 0,
        },
      ],
    },
  });
}

export class GSTR3B extends Report {
  static title = 'GSTR3B';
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
      [
        '3.1(c)',
        t`Nil rated and exempted supplies`,
        { taxable: data.nilExempt },
      ],
      ['3.1(e)', t`Non-GST supplies`, { taxable: data.nonGst }],
      ...data.interStateUnregistered.map(
        (row) =>
          ['3.2', t`Unregistered persons, ${row.place}`, row] as [
            string,
            string,
            Partial<TaxedTotals>
          ]
      ),
      ['4(A)(5)', t`Input tax credit, all other`, data.itc],
      ['', t`Net tax before set-off`, data.net],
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
