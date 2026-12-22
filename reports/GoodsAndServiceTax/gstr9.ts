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
 * Not worked out (Ledra has no data for them): advances, ISD, amendments,
 * and the paid-through-cash/ITC columns of Table 9.
 */
import type { Fyo } from 'fyo';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { isZeroRated } from 'regional/in/gstSupply';
import {
  getImportIgst,
  getItcReversals,
  ItcHeads,
  ReversalReason,
} from 'regional/in/itc';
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
  table4: {
    b2c: Gstr9Amounts;
    b2b: Gstr9Amounts;
    /** 4C, 4D: with payment of IGST */
    exports: Gstr9Amounts;
    sez: Gstr9Amounts;
    deemed: Gstr9Amounts;
    /** 4G: purchases on which we owe the tax */
    reverseCharge: Gstr9Amounts;
    crNotes: Gstr9Amounts;
  };
  table5: {
    /** 5A, 5B: without payment of tax */
    exports: Gstr9Amounts;
    sez: Gstr9Amounts;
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
  /** 6C, 6D: reverse charge purchases from unregistered and registered */
  itcRcmUnregistered: Record<ItcType, Gstr9Amounts>;
  itcRcmRegistered: Record<ItcType, Gstr9Amounts>;
  /** 6F: services from abroad */
  itcImportServices: Gstr9Amounts;
  /** 6E: IGST paid to customs on goods, inputs and capital goods */
  itcImportGoods: Record<'ip' | 'cg', Gstr9Amounts>;
  /** 6H: credit given back earlier and claimed again */
  itcReclaimed: Gstr9Amounts;
  /** Table 7: credit given back or not allowed, by reason */
  itcReversed: Record<ReversalReason, Gstr9Amounts>;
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

function addTax(into: Gstr9Amounts, heads: Partial<ItcHeads>) {
  into.iamt = round(into.iamt + (heads.igst?.float ?? 0));
  into.camt = round(into.camt + (heads.cgst?.float ?? 0));
  into.samt = round(into.samt + (heads.sgst?.float ?? 0));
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
  const table4 = {
    b2c: empty(),
    b2b: empty(),
    exports: empty(),
    sez: empty(),
    deemed: empty(),
    reverseCharge: empty(),
    crNotes: empty(),
  };
  const table5 = {
    exports: empty(),
    sez: empty(),
    exempt: empty(),
    nil: empty(),
    nonGst: empty(),
    crNotes: empty(),
  };
  const hsnOutward = new Map<string, Gstr9HsnRow>();

  for (const invoice of sales.invoices) {
    const zeroRated = isZeroRated(invoice.supplyType);
    const withTax = invoice.lines.some((line) => !line.igst.isZero());
    for (const line of invoice.lines) {
      addHsn(hsnOutward, line);
      const taxed = zeroRated ? withTax : line.kind === 'taxable';
      if (invoice.isReturn) {
        // Credit notes are reported as positive amounts and subtracted.
        add(taxed ? table4.crNotes : table5.crNotes, line, -1);
      } else if (zeroRated) {
        const table = taxed ? table4 : table5;
        add(invoice.supplyType === 'Export' ? table.exports : table.sez, line);
      } else if (taxed && invoice.supplyType === 'Deemed Export') {
        add(table4.deemed, line);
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

  const { hsnInward, warnings, reverseCharge, ...credits } =
    await getInwardTotals(fyo, fromDate, toDate);
  table4.reverseCharge = reverseCharge;

  const taxableTurnover = empty();
  for (const key of ['txval', 'iamt', 'camt', 'samt', 'csamt'] as const) {
    taxableTurnover[key] = round(
      table4.b2c[key] +
        table4.b2b[key] +
        table4.exports[key] +
        table4.sez[key] +
        table4.deemed[key] +
        table4.reverseCharge[key] -
        table4.crNotes[key]
    );
  }
  const untaxedTurnover = round(
    table5.exports.txval +
      table5.sez.txval +
      table5.exempt.txval +
      table5.nil.txval +
      table5.nonGst.txval -
      table5.crNotes.txval
  );

  return {
    year,
    table4,
    table5,
    taxableTurnover,
    untaxedTurnover,
    // 5N leaves out the purchases in 4G.
    totalTurnover: round(
      taxableTurnover.txval - table4.reverseCharge.txval + untaxedTurnover
    ),
    ...credits,
    hsnOutward: sortHsn(hsnOutward),
    hsnInward,
    warnings: [...sales.warnings, ...warnings],
  };
}

/** Input tax credit split as Table 6 wants, and the reverse charge tax owed. */
export async function getInwardTotals(
  fyo: Fyo,
  fromDate: string,
  toDate: string
) {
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

  const byType = (): Record<ItcType, Gstr9Amounts> => ({
    ip: empty(),
    cg: empty(),
    is: empty(),
  });
  const itc = byType();
  const itcRcmUnregistered = byType();
  const itcRcmRegistered = byType();
  const itcImportServices = empty();
  const reverseCharge = empty();
  const itcImportGoods = { ip: empty(), cg: empty() };
  const itcReclaimed = empty();
  const itcReversed: Record<ReversalReason, Gstr9Amounts> = {
    'Rule 37': empty(),
    'Rule 37A': empty(),
    'Rule 38': empty(),
    'Rule 42': empty(),
    'Rule 43': empty(),
    'Section 17(5)': empty(),
    Other: empty(),
  };
  for (const row of await getImportIgst(fyo, fromDate, toDate)) {
    addTax(row.capitalGoods ? itcImportGoods.cg : itcImportGoods.ip, row);
    if (row.blocked) {
      addTax(itcReversed['Section 17(5)'], { igst: row.igst });
    }
  }
  for (const row of await getItcReversals(fyo, fromDate, toDate)) {
    addTax(
      row.type === 'Reclaim' ? itcReclaimed : itcReversed[row.reason],
      row
    );
  }
  const hsnInward = new Map<string, Gstr9HsnRow>();
  const warnings: string[] = [];
  for (const doc of docs) {
    const row = report.getGstrRowFromDoc(doc, gstin);
    const isRcm = row.reverseCharge === 'Y';
    const isAbroad = report._partyMap.get(doc.party!)?.gstType === 'Overseas';
    const lines = await getGstr1Lines(fyo, doc, items);
    (doc.items ?? []).forEach((item, index) => {
      const line = lines[index];
      if (!line) {
        return;
      }
      addHsn(hsnInward, line);
      // Otherwise credit needs tax charged by a registered supplier.
      if (line.kind !== 'taxable' || (!row.gstin && !isRcm)) {
        return;
      }
      if (isRcm) {
        add(reverseCharge, line);
      }
      if (item.get('blockedCredit')) {
        addTax(itcReversed['Section 17(5)'], line);
      }
      if (isRcm && isAbroad) {
        add(itcImportServices, line);
        return;
      }
      const kind: ItcType = services.has(item.item ?? '')
        ? 'is'
        : assetAccounts.has(String(item.account ?? ''))
        ? 'cg'
        : 'ip';
      const credit = !isRcm
        ? itc
        : row.gstin
        ? itcRcmRegistered
        : itcRcmUnregistered;
      add(credit[kind], line);
    });
  }
  return {
    itc,
    itcRcmUnregistered,
    itcRcmRegistered,
    itcImportServices,
    itcImportGoods,
    itcReclaimed,
    itcReversed,
    reverseCharge,
    hsnInward: sortHsn(hsnInward),
    warnings,
  };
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
  const itcRows = (credit: Record<ItcType, Gstr9Amounts>) =>
    (['ip', 'cg', 'is'] as const).map((itc_typ) => ({
      itc_typ,
      ...pick(credit[itc_typ]),
    }));
  // Exports and SEZ supplies carry IGST only: the schema allows no CGST or
  // SGST keys on them.
  const igstOnly = ({ txval, iamt, csamt }: Gstr9Amounts) => ({
    txval,
    iamt,
    csamt,
  });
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
      exp: igstOnly(data.table4.exports),
      sez: igstOnly(data.table4.sez),
      deemed: supply(data.table4.deemed),
      at: supply(zero),
      rchrg: supply(data.table4.reverseCharge),
      cr_nt: supply(data.table4.crNotes),
      dr_nt: supply(zero),
      amd_pos: supply(zero),
      amd_neg: supply(zero),
    },
    table5: {
      zero_rtd: { txval: data.table5.exports.txval },
      sez: { txval: data.table5.sez.txval },
      rchrg: { txval: 0 },
      exmt: { txval: data.table5.exempt.txval },
      nil: { txval: data.table5.nil.txval },
      non_gst: { txval: data.table5.nonGst.txval },
      cr_nt: { txval: data.table5.crNotes.txval },
      dr_nt: { txval: 0 },
      amd_pos: { txval: 0 },
      amd_neg: { txval: 0 },
    },
    table6: {
      supp_non_rchrg: itcRows(data.itc),
      supp_rchrg_unreg: itcRows(data.itcRcmUnregistered),
      supp_rchrg_reg: itcRows(data.itcRcmRegistered),
      iog: (['ip', 'cg'] as const).map((itc_typ) => ({
        itc_typ,
        iamt: data.itcImportGoods[itc_typ].iamt,
        csamt: 0,
      })),
      itc_clmd: pick(data.itcReclaimed),
      ios: {
        iamt: data.itcImportServices.iamt,
        csamt: data.itcImportServices.csamt,
      },
    },
    table7: {
      rule37: pick(data.itcReversed['Rule 37']),
      rule37A: pick(data.itcReversed['Rule 37A']),
      rule38: pick(data.itcReversed['Rule 38']),
      rule42: pick(data.itcReversed['Rule 42']),
      rule43: pick(data.itcReversed['Rule 43']),
      sec17: pick(data.itcReversed['Section 17(5)']),
      other: [{ desc: 'Other', ...pick(data.itcReversed.Other) }],
    },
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

export function sumItc(credit: Record<ItcType, Gstr9Amounts>): Gstr9Amounts {
  const total = empty();
  for (const kind of ['ip', 'cg', 'is'] as const) {
    for (const key of ['txval', 'iamt', 'camt', 'samt', 'csamt'] as const) {
      total[key] = round(total[key] + credit[kind][key]);
    }
  }
  return total;
}
