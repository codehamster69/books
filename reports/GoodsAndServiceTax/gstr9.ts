/**
 * GSTR-9 (annual return of a regular taxpayer) worked out from the books for
 * one financial year: outward supplies (Tables 4 and 5), input tax credit on
 * domestic purchases (Table 6B), tax payable (Table 9) and the HSN summaries
 * (Tables 17 and 18).
 *
 * The JSON follows the GSTR-9 save layout used by GST Suvidha Providers
 * (table4.b2b, table6.supp_non_rchrg and so on). It has not been checked
 * against a file from the GST portal's offline tool, so compare the figures
 * with the portal's auto-filled GSTR-9 before filing.
 *
 * Not worked out (Ledra has no data for them): exports and SEZ supplies,
 * deemed exports, advances, reverse charge, imports, ISD, reversals
 * (Table 7), amendments, and the paid-through-cash/ITC columns of Table 9.
 */
import type { Fyo } from 'fyo';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { GSTR2 } from './GSTR2';
import { getGstr1Data, getGstr1Lines, Gstr1Line, loadItems } from './gstr1Json';

export interface Gstr9Amounts {
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

export type ItcType = 'ip' | 'cg' | 'is';

export interface Gstr9HsnRow {
  hsn: string;
  uqc: string;
  qty: number;
  rate: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
}

export interface Gstr9Data {
  /** First year of the financial year, e.g. 2025 for 2025-26 */
  year: number;
  table4: { b2c: Gstr9Amounts; b2b: Gstr9Amounts; crNotes: Gstr9Amounts };
  table5: {
    exempt: Gstr9Amounts;
    nil: Gstr9Amounts;
    nonGst: Gstr9Amounts;
    crNotes: Gstr9Amounts;
  };
  /** 4N: taxable supplies net of credit notes */
  taxableTurnover: Gstr9Amounts;
  /** 5M: supplies on which no tax is payable, net of credit notes */
  untaxedTurnover: number;
  /** 5N: total turnover */
  totalTurnover: number;
  /** 6B: credit on purchases from registered suppliers, by kind */
  itc: Record<ItcType, Gstr9Amounts>;
  hsnOutward: Gstr9HsnRow[];
  hsnInward: Gstr9HsnRow[];
  warnings: string[];
}

const round = (value: number) => Math.round(value * 100) / 100 || 0;
const empty = (): Gstr9Amounts => ({
  txval: 0,
  iamt: 0,
  camt: 0,
  samt: 0,
  csamt: 0,
});

function add(into: Gstr9Amounts, line: Gstr1Line, sign = 1) {
  into.txval = round(into.txval + sign * line.taxable.float);
  into.iamt = round(into.iamt + sign * line.igst.float);
  into.camt = round(into.camt + sign * line.cgst.float);
  into.samt = round(into.samt + sign * line.sgst.float);
}

function addHsn(rows: Map<string, Gstr9HsnRow>, line: Gstr1Line) {
  const key = `${line.hsn}\u0000${line.uqc}\u0000${line.rate}`;
  const row = rows.get(key) ?? {
    hsn: line.hsn,
    uqc: line.uqc,
    qty: 0,
    rate: line.rate,
    txval: 0,
    iamt: 0,
    camt: 0,
    samt: 0,
  };
  row.qty = round(row.qty + line.quantity);
  row.txval = round(row.txval + line.taxable.float);
  row.iamt = round(row.iamt + line.igst.float);
  row.camt = round(row.camt + line.cgst.float);
  row.samt = round(row.samt + line.sgst.float);
  rows.set(key, row);
}

const sortHsn = (rows: Map<string, Gstr9HsnRow>) =>
  [...rows.values()]
    .filter((row) => row.txval !== 0 || row.qty !== 0)
    .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);

export function getFinancialYear(year: number) {
  return { fromDate: `${year}-04-01`, toDate: `${year + 1}-03-31` };
}

export async function getGstr9Data(fyo: Fyo, year: number): Promise<Gstr9Data> {
  const { fromDate, toDate } = getFinancialYear(year);
  const sales = await getGstr1Data(fyo, fromDate, toDate);
  const table4 = { b2c: empty(), b2b: empty(), crNotes: empty() };
  const table5 = {
    exempt: empty(),
    nil: empty(),
    nonGst: empty(),
    crNotes: empty(),
  };
  const hsnOutward = new Map<string, Gstr9HsnRow>();

  for (const invoice of sales.invoices) {
    for (const line of invoice.lines) {
      addHsn(hsnOutward, line);
      const taxed = line.kind === 'taxable';
      if (invoice.isReturn) {
        // Credit notes are reported as positive amounts and subtracted.
        add(taxed ? table4.crNotes : table5.crNotes, line, -1);
      } else if (taxed) {
        add(invoice.ctin ? table4.b2b : table4.b2c, line);
      } else {
        add(
          line.kind === 'exempt'
            ? table5.exempt
            : line.kind === 'nonGst'
            ? table5.nonGst
            : table5.nil,
          line
        );
      }
    }
  }

  const taxableTurnover = empty();
  for (const key of ['txval', 'iamt', 'camt', 'samt', 'csamt'] as const) {
    taxableTurnover[key] = round(
      table4.b2c[key] + table4.b2b[key] - table4.crNotes[key]
    );
  }
  const untaxedTurnover = round(
    table5.exempt.txval +
      table5.nil.txval +
      table5.nonGst.txval -
      table5.crNotes.txval
  );

  const { itc, hsnInward, warnings } = await getInward(fyo, fromDate, toDate);
  return {
    year,
    table4,
    table5,
    taxableTurnover,
    untaxedTurnover,
    totalTurnover: round(taxableTurnover.txval + untaxedTurnover),
    itc,
    hsnOutward: sortHsn(hsnOutward),
    hsnInward,
    warnings: [...sales.warnings, ...warnings],
  };
}

/** Credit on purchases from registered suppliers, split as Table 6B wants. */
async function getInward(fyo: Fyo, fromDate: string, toDate: string) {
  const report = new GSTR2(fyo);
  report.fromDate = fromDate;
  report.toDate = toDate;
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null;
  const docs = (await report.loadInvoiceDocs()) as Invoice[];
  const names = docs.flatMap((doc) =>
    (doc.items ?? []).map((item) => item.item ?? '')
  );
  const items = await loadItems(fyo, names);
  const services = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Item, {
        fields: ['name'],
        filters: { itemType: 'Service' },
      })
    ).map((row) => String(row.name))
  );
  const assetAccounts = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['name'],
        filters: { rootType: 'Asset' },
      })
    ).map((row) => String(row.name))
  );

  const itc: Record<ItcType, Gstr9Amounts> = {
    ip: empty(),
    cg: empty(),
    is: empty(),
  };
  const hsnInward = new Map<string, Gstr9HsnRow>();
  const warnings: string[] = [];
  for (const doc of docs) {
    const row = report.getGstrRowFromDoc(doc, gstin);
    const lines = await getGstr1Lines(fyo, doc, items);
    (doc.items ?? []).forEach((item, index) => {
      const line = lines[index];
      if (!line) {
        return;
      }
      addHsn(hsnInward, line);
      // Credit is available only on tax charged by a registered supplier.
      if (!row.gstin || line.kind !== 'taxable') {
        return;
      }
      const kind: ItcType = services.has(item.item ?? '')
        ? 'is'
        : assetAccounts.has(String(item.account ?? ''))
        ? 'cg'
        : 'ip';
      add(itc[kind], line);
    });
  }
  return { itc, hsnInward: sortHsn(hsnInward), warnings };
}

const pick = ({ iamt, camt, samt, csamt }: Gstr9Amounts) => ({
  iamt,
  camt,
  samt,
  csamt,
});

/** GSTR-9 JSON in the save layout (see the note at the top of this file). */
export function buildGstr9Json(data: Gstr9Data, gstin: string): string {
  const zero = empty();
  const supply = (amounts: Gstr9Amounts) => ({ ...amounts });
  const itcRows = (['ip', 'cg', 'is'] as const).map((itc_typ) => ({
    itc_typ,
    ...pick(data.itc[itc_typ]),
  }));
  // GSTN's save schema: items needs at least one row, and service codes
  // (starting 99) take no unit or quantity. From FY 2024-25 the form has no
  // differential-rate flag, so GSTN's offline tool (v2.2) leaves it out.
  const hsn = (rows: Gstr9HsnRow[]) => ({
    items: rows.map((row) => ({
      hsn_sc: row.hsn.slice(0, 8),
      ...(row.hsn.startsWith('99') ? {} : { uqc: row.uqc, qty: row.qty }),
      txval: row.txval,
      ...(data.year >= 2024 ? {} : { isconcesstional: 'N' }),
      rt: row.rate,
      iamt: row.iamt,
      camt: row.camt,
      samt: row.samt,
      csamt: 0,
    })),
  });
  const payable = (amount: number) => ({ txpyble: amount });
  return JSON.stringify({
    gstin,
    fp: `03${data.year + 1}`,
    table4: {
      b2c: supply(data.table4.b2c),
      b2b: supply(data.table4.b2b),
      // Exports and SEZ supplies carry IGST only: the schema allows no
      // CGST or SGST keys here.
      exp: { txval: 0, iamt: 0, csamt: 0 },
      sez: { txval: 0, iamt: 0, csamt: 0 },
      deemed: supply(zero),
      at: supply(zero),
      rchrg: supply(zero),
      cr_nt: supply(data.table4.crNotes),
      dr_nt: supply(zero),
      amd_pos: supply(zero),
      amd_neg: supply(zero),
    },
    table5: {
      zero_rtd: { txval: 0 },
      sez: { txval: 0 },
      rchrg: { txval: 0 },
      exmt: { txval: data.table5.exempt.txval },
      nil: { txval: data.table5.nil.txval },
      non_gst: { txval: data.table5.nonGst.txval },
      cr_nt: { txval: data.table5.crNotes.txval },
      dr_nt: { txval: 0 },
      amd_pos: { txval: 0 },
      amd_neg: { txval: 0 },
    },
    table6: { supp_non_rchrg: itcRows },
    table9: {
      iamt: payable(data.taxableTurnover.iamt),
      camt: payable(data.taxableTurnover.camt),
      samt: payable(data.taxableTurnover.samt),
      csamt: payable(0),
    },
    ...(data.hsnOutward.length ? { table17: hsn(data.hsnOutward) } : {}),
    ...(data.hsnInward.length ? { table18: hsn(data.hsnInward) } : {}),
  });
}

export function sumItc(data: Gstr9Data): Gstr9Amounts {
  const total = empty();
  for (const kind of ['ip', 'cg', 'is'] as const) {
    for (const key of ['txval', 'iamt', 'camt', 'samt', 'csamt'] as const) {
      total[key] = round(total[key] + data.itc[kind][key]);
    }
  }
  return total;
}
