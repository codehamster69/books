import { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { Invoice, TaxDetail } from 'models/baseModels/Invoice/Invoice';
import { InvoiceItem } from 'models/baseModels/InvoiceItem/InvoiceItem';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { isZeroRated, SupplyType } from 'regional/in/gstSupply';
import { getInvoiceType } from './gstExporter';
import { getB2clThreshold, getStateCode } from 'regional/in/gst-rules';
import { BaseGSTR, gstPeriodFilter } from './BaseGSTR';
import { GSTR1 } from './GSTR1';
import { GSTRRow } from './types';

/**
 * Full GSTR-1 in the GSTN offline tool's JSON layout: every section in one
 * file. All amounts are exact Money sums; they are rounded to 2 decimals only
 * when written.
 *
 * Section rules:
 * - Only lines with a positive GST rate go to b2b, b2cl, b2cs, cdnr and cdnur.
 *   Zero-rated, exempt and non-GST lines go to nil (table 8), split by
 *   inter/intra-state and registered/unregistered buyer.
 * - Credit notes (return invoices) to registered buyers go to cdnr. Credit
 *   notes to unregistered buyers go to cdnur when the original invoice was a
 *   B2CL invoice; otherwise they net into b2cs, as GSTN expects.
 * - hsn is split into hsn_b2b and hsn_b2c (GSTN Phase-III layout, mandatory
 *   from the May 2025 tax period) and covers every line, nil-rated included.
 *   Credit notes reduce the HSN totals.
 * - doc_issue counts submitted and cancelled invoices per number series
 *   (doc 1, invoices for outward supply) and credit notes (doc 5).
 * - Exports go to exp, with or without payment of IGST as posted. SEZ and
 *   deemed export invoices stay in b2b under their own invoice types. Neither
 *   goes to nil, even when made without tax under an LUT.
 * - doc_issue also counts self-invoices (doc 2): purchases under reverse
 *   charge from suppliers without a GSTIN.
 */
export const GSTR1_JSON_VERSION = 'GST3.2.2';

type Head = 'igst' | 'cgst' | 'sgst';
const heads: Head[] = ['igst', 'cgst', 'sgst'];
const headAccount: Record<Head, string> = {
  igst: 'IGST',
  cgst: 'CGST',
  sgst: 'SGST',
};

export type LineKind = 'taxable' | 'nil' | 'exempt' | 'nonGst';

export interface Gstr1Line {
  kind: LineKind;
  rate: number;
  hsn: string;
  description: string;
  uqc: string;
  quantity: number;
  taxable: Money;
  igst: Money;
  cgst: Money;
  sgst: Money;
}

export interface Gstr1Invoice {
  name: string;
  date: string;
  value: Money;
  isReturn: boolean;
  returnAgainst?: string;
  ctin: string;
  pos: string;
  inState: boolean;
  supplyType: SupplyType;
  /** Export details, when entered */
  shippingBill?: { number: string; date: string; port: string };
  lines: Gstr1Line[];
}

interface Original {
  date: string;
  value: Money;
  b2cl: boolean;
}

export interface Gstr1Data {
  invoices: Gstr1Invoice[];
  cancelled: { name: string; isReturn: boolean }[];
  /** Purchases under reverse charge from suppliers without a GSTIN */
  selfInvoices: { name: string; cancelled: boolean }[];
  /** Name, date and value of every invoice a credit note in the period points to */
  originals: Map<string, Original>;
  warnings: string[];
}

/** GSTN unit quantity codes for common unit names; anything else is OTH. */
const uqcByUnit: Record<string, string> = {
  unit: 'UNT',
  units: 'UNT',
  nos: 'NOS',
  no: 'NOS',
  pcs: 'PCS',
  pc: 'PCS',
  piece: 'PCS',
  kg: 'KGS',
  kgs: 'KGS',
  gram: 'GMS',
  grams: 'GMS',
  g: 'GMS',
  gms: 'GMS',
  litre: 'LTR',
  liter: 'LTR',
  ltr: 'LTR',
  l: 'LTR',
  ml: 'MLT',
  meter: 'MTR',
  metre: 'MTR',
  mtr: 'MTR',
  m: 'MTR',
  box: 'BOX',
  dozen: 'DOZ',
  doz: 'DOZ',
  pair: 'PRS',
  set: 'SET',
  bag: 'BAG',
  bottle: 'BTL',
  ton: 'TON',
  tonne: 'TON',
  quintal: 'QTL',
  sqm: 'SQM',
  sqft: 'SQF',
  hour: 'OTH',
  day: 'OTH',
};

export function getUqc(unit: string | undefined, hsn: string): string {
  // Services (SAC codes start with 99) have no quantity.
  if (hsn.startsWith('99')) {
    return 'NA';
  }
  return uqcByUnit[(unit ?? '').trim().toLowerCase()] ?? 'OTH';
}

const amount = (money: Money) => Number(money.round(2));

/**
 * The item master keeps HSN as text; the invoice line keeps it as a number,
 * which drops the leading zero of chapters 01-09. Prefer the master and
 * restore an even digit count (HSN codes have 4, 6 or 8 digits) otherwise.
 */
export function getHsn(master: string | undefined, line: unknown): string {
  const text = (master ?? '').trim();
  if (text) {
    return text;
  }
  const digits = line ? String(line).trim() : '';
  return digits.length % 2 ? `0${digits}` : digits;
}

export function allocate(total: Money, weights: Money[]): Money[] {
  const zero = total.sub(total);
  const sum = weights.reduce((acc, weight) => acc.add(weight), zero);
  if (sum.eq(total)) {
    return weights;
  }
  if (sum.isZero()) {
    return weights.map((_, index) => (index === 0 ? total : zero));
  }
  let weightSoFar = zero;
  let allocated = zero;
  return weights.map((weight) => {
    weightSoFar = weightSoFar.add(weight);
    const cumulative = weightSoFar.eq(sum)
      ? total
      : total.mul(weightSoFar).div(sum).clip();
    const share = cumulative.sub(allocated);
    allocated = cumulative;
    return share;
  });
}

async function getLineKind(
  invoice: Invoice,
  item: InvoiceItem
): Promise<{ kind: LineKind; rates: Record<Head, number> }> {
  const rates: Record<Head, number> = { igst: 0, cgst: 0, sgst: 0 };
  if (!item.tax) {
    return { kind: 'nil', rates };
  }
  const tax = await invoice.getTax(item.tax);
  let kind: LineKind | undefined;
  for (const { account, rate } of (tax.details ?? []) as TaxDetail[]) {
    if (account === 'Exempt') {
      kind = 'exempt';
    } else if (account === 'Non GST') {
      kind = 'nonGst';
    } else if (account === 'Nil Rated') {
      kind = 'nil';
    }
    for (const head of heads) {
      if (account === headAccount[head]) {
        rates[head] += rate ?? 0;
      }
    }
  }
  const total = rates.igst + rates.cgst + rates.sgst;
  return { kind: kind ?? (total > 0 ? 'taxable' : 'nil'), rates };
}

/**
 * The invoice split into lines with their exact taxable value (after item and
 * invoice discounts) and their share of the tax actually posted on the
 * invoice, in company currency. Return invoices carry negative amounts.
 */
export async function getGstr1Lines(
  fyo: Fyo,
  invoice: Invoice,
  items: Map<string, { hsn?: string; unit?: string }>
): Promise<Gstr1Line[]> {
  const zero = fyo.pesa(0);
  const lines: (Gstr1Line & { weights: Record<Head, Money> })[] = [];
  for (const item of invoice.items ?? []) {
    const { kind, rates } = await getLineKind(invoice, item);
    const base = invoice.getItemTaxableAmount(item);
    const master = items.get(item.item ?? '') ?? {};
    const hsn = getHsn(master.hsn, item.hsnCode);
    const quantity = Math.abs(item.quantity ?? 0);
    lines.push({
      kind,
      rate: kind === 'taxable' ? rates.igst + rates.cgst + rates.sgst : 0,
      hsn,
      description: String(item.item ?? '').slice(0, 30),
      uqc: getUqc(item.unit ?? master.unit, hsn),
      quantity: invoice.isReturn ? -quantity : quantity,
      taxable: base,
      igst: zero,
      cgst: zero,
      sgst: zero,
      weights: {
        igst: base.percent(rates.igst),
        cgst: base.percent(rates.cgst),
        sgst: base.percent(rates.sgst),
      },
    });
  }

  if (!invoice.discountAfterTax) {
    const discount = invoice.getInvoiceDiscountAmount();
    const signed = invoice.isReturn ? discount.abs().neg() : discount;
    const shares = allocate(
      signed,
      lines.map((line) => line.taxable)
    );
    lines.forEach((line, index) => {
      line.taxable = line.taxable.sub(shares[index]);
    });
  }

  // Spread the tax actually posted (which may differ from tax calculated on
  // the discounted base by rounding) over the lines that carry that head.
  for (const head of heads) {
    const posted = (invoice.taxes ?? []).reduce(
      (sum, tax) =>
        tax.account === headAccount[head] ? sum.add(tax.amount ?? zero) : sum,
      zero
    );
    const shares = allocate(
      posted,
      lines.map((line) => line.weights[head])
    );
    lines.forEach((line, index) => {
      line[head] = shares[index];
    });
  }

  return lines.map((line) => {
    const { weights, ...rest } = line;
    void weights;
    const exchangeRate = invoice.exchangeRate ?? 1;
    if (exchangeRate !== 1) {
      rest.taxable = rest.taxable.mul(exchangeRate);
      for (const head of heads) {
        rest[head] = rest[head].mul(exchangeRate);
      }
    }
    return rest;
  });
}

export async function getGstr1Data(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<Gstr1Data> {
  const report = new GSTR1(fyo);
  report.fromDate = fromDate;
  report.toDate = toDate;
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null;

  const docs = await report.loadInvoiceDocs();
  const items = await loadItems(
    fyo,
    docs.flatMap((doc) => (doc.items ?? []).map((item) => item.item ?? ''))
  );

  const warnings: string[] = [];
  const invoices: Gstr1Invoice[] = [];
  for (const doc of docs) {
    const row = report.getGstrRowFromDoc(doc, gstin);
    const lines = await getGstr1Lines(fyo, doc, items);
    for (const line of lines) {
      if (!line.hsn) {
        warnings.push(`${doc.name!}: item "${line.description}" has no HSN`);
      }
    }
    const charged = (head: Head) => lines.some((line) => !line[head].isZero());
    if (!row.inState && (charged('cgst') || charged('sgst'))) {
      warnings.push(
        `${doc.name!}: inter-state supply to ${
          row.place
        } charged CGST/SGST instead of IGST`
      );
    } else if (row.inState && charged('igst')) {
      warnings.push(
        `${doc.name!}: intra-state supply charged IGST instead of CGST/SGST`
      );
    }
    invoices.push(toGstr1Invoice(doc, row, lines));
  }

  const originals = await loadOriginals(report, invoices, gstin);
  const cancelled = (
    await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
      fields: ['name', 'returnAgainst'],
      filters: {
        date: gstPeriodFilter(fromDate, toDate),
        cancelled: true,
      },
    })
  ).map((raw) => ({
    name: raw.name as string,
    isReturn: !!raw.returnAgainst,
  }));

  const selfInvoices = await getSelfInvoices(fyo, fromDate, toDate);

  return { invoices, cancelled, selfInvoices, originals, warnings };
}

async function getSelfInvoices(fyo: Fyo, fromDate: string, toDate: string) {
  const purchases = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields: ['name', 'party', 'cancelled', 'returnAgainst'],
    filters: {
      date: gstPeriodFilter(fromDate, toDate),
      submitted: true,
      reverseCharge: true,
    },
  });
  if (!purchases.length) {
    return [];
  }
  const parties = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'gstin'],
  });
  const registered = new Set(
    parties.filter((row) => row.gstin).map((row) => row.name)
  );
  return purchases
    .filter((row) => !row.returnAgainst && !registered.has(row.party as string))
    .map((row) => ({ name: row.name as string, cancelled: !!row.cancelled }));
}

function toGstr1Invoice(
  doc: Invoice,
  row: GSTRRow,
  lines: Gstr1Line[]
): Gstr1Invoice {
  return {
    name: doc.name!,
    date: DateTime.fromJSDate(doc.date!).toISODate(),
    value: (doc.grandTotal ?? doc.fyo.pesa(0)).mul(doc.exchangeRate ?? 1),
    isReturn: !!doc.isReturn,
    returnAgainst: doc.returnAgainst || undefined,
    ctin: row.gstin,
    pos: getStateCode(row.place) ?? '',
    inState: row.inState,
    supplyType: row.supplyType,
    shippingBill: getShippingBill(doc),
    lines,
  };
}

function getShippingBill(doc: Invoice) {
  const number = String(doc.get('shippingBillNo') ?? '').trim();
  const date = doc.get('shippingBillDate') as Date | undefined;
  const port = String(doc.get('portCode') ?? '').trim();
  if (!number || !date) {
    return undefined;
  }
  return {
    number,
    date: DateTime.fromJSDate(date).toISODate(),
    port: port.toUpperCase(),
  };
}

export async function loadItems(fyo: Fyo, names: string[]) {
  const map = new Map<
    string,
    { hsn?: string; unit?: string; isService?: boolean }
  >();
  const unique = [...new Set(names.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 500) {
    const rows = await fyo.db.getAllRaw(ModelNameEnum.Item, {
      fields: ['name', 'hsnCode', 'unit', 'itemType'],
      filters: { name: ['in', unique.slice(i, i + 500)] },
    });
    for (const row of rows) {
      map.set(row.name as string, {
        hsn: (row.hsnCode as string) || undefined,
        unit: (row.unit as string) || undefined,
        isService: row.itemType === 'Service',
      });
    }
  }
  return map;
}

/** Invoices that credit notes in the period return against, wherever dated. */
async function loadOriginals(
  report: BaseGSTR,
  invoices: Gstr1Invoice[],
  gstin: string | null
) {
  const fyo = report.fyo;
  const originals = new Map<string, Original>();
  const inPeriod = new Map(invoices.map((inv) => [inv.name, inv]));
  const wanted = [
    ...new Set(
      invoices
        .filter((inv) => inv.isReturn && inv.returnAgainst)
        .map((inv) => inv.returnAgainst!)
    ),
  ];
  for (const name of wanted) {
    let original = inPeriod.get(name);
    if (!original) {
      const doc = (await fyo.doc.getDoc(
        ModelNameEnum.SalesInvoice,
        name
      )) as Invoice;
      await report._loadPartiesAndAddresses(
        [doc.party!],
        [(doc.billingAddress as string | undefined) ?? undefined]
      );
      original = toGstr1Invoice(doc, report.getGstrRowFromDoc(doc, gstin), []);
    }
    originals.set(name, {
      date: original.date,
      value: original.value,
      b2cl: isB2CL(original),
    });
  }
  return originals;
}

/** Inter-state sale to an unregistered buyer above the B2CL limit in force. */
export function isB2CL(
  invoice: Pick<
    Gstr1Invoice,
    'ctin' | 'inState' | 'value' | 'date' | 'supplyType'
  >
): boolean {
  return (
    !invoice.ctin &&
    !invoice.inState &&
    invoice.supplyType !== 'Export' &&
    invoice.value.abs().gt(getB2clThreshold(invoice.date))
  );
}

interface ItemDetail {
  rt: number;
  txval: number;
  iamt: number;
  camt?: number;
  samt?: number;
  csamt: number;
}

interface RateTotals {
  rate: number;
  taxable: Money;
  igst: Money;
  cgst: Money;
  sgst: Money;
}

function byRate(
  fyo: Fyo,
  lines: Gstr1Line[],
  sign = 1,
  untaxed = false
): RateTotals[] {
  const groups = new Map<number, RateTotals>();
  for (const line of lines) {
    if (line.kind !== 'taxable' && !untaxed) {
      continue;
    }
    const group = groups.get(line.rate) ?? {
      rate: line.rate,
      taxable: fyo.pesa(0),
      igst: fyo.pesa(0),
      cgst: fyo.pesa(0),
      sgst: fyo.pesa(0),
    };
    group.taxable = group.taxable.add(line.taxable.mul(sign));
    for (const head of heads) {
      group[head] = group[head].add(line[head].mul(sign));
    }
    groups.set(line.rate, group);
  }
  return [...groups.values()].sort((a, b) => a.rate - b.rate);
}

function items(groups: RateTotals[], interOnly = false) {
  return groups.map((group, index) => {
    const itm_det: ItemDetail = {
      rt: group.rate,
      txval: amount(group.taxable),
      iamt: amount(group.igst),
      csamt: 0,
    };
    if (!interOnly) {
      itm_det.camt = amount(group.cgst);
      itm_det.samt = amount(group.sgst);
    }
    return { num: index + 1, itm_det };
  });
}

const gstnDate = (iso: string) => DateTime.fromISO(iso).toFormat('dd-MM-yyyy');

function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true });
}

export function buildGstr1Json(
  fyo: Fyo,
  data: Gstr1Data,
  gstin: string,
  toDate: string
): Record<string, unknown> {
  const zero = () => fyo.pesa(0);
  const b2b = new Map<string, Record<string, unknown>[]>();
  const b2cl = new Map<string, Record<string, unknown>[]>();
  const b2cs = new Map<
    string,
    RateTotals & { inState: boolean; pos: string }
  >();
  const cdnr = new Map<string, Record<string, unknown>[]>();
  const cdnur: Record<string, unknown>[] = [];
  const exp = new Map<string, Record<string, unknown>[]>();
  const nil = new Map<string, { nil: Money; expt: Money; ngsup: Money }>();
  const hsn = {
    b2b: new Map<string, RateTotals & Omit<Gstr1Line, 'kind'>>(),
    b2c: new Map<string, RateTotals & Omit<Gstr1Line, 'kind'>>(),
  };

  const addB2cs = (invoice: Gstr1Invoice) => {
    for (const group of byRate(fyo, invoice.lines)) {
      const key = `${invoice.inState ? 'INTRA' : 'INTER'}|${invoice.pos}|${
        group.rate
      }`;
      const entry = b2cs.get(key) ?? {
        rate: group.rate,
        inState: invoice.inState,
        pos: invoice.pos,
        taxable: zero(),
        igst: zero(),
        cgst: zero(),
        sgst: zero(),
      };
      entry.taxable = entry.taxable.add(group.taxable);
      for (const head of heads) {
        entry[head] = entry[head].add(group[head]);
      }
      b2cs.set(key, entry);
    }
  };

  for (const invoice of data.invoices) {
    const registered = !!invoice.ctin;
    const zeroRated = isZeroRated(invoice.supplyType);
    const isExport = invoice.supplyType === 'Export';
    const taxable =
      zeroRated || invoice.lines.some((line) => line.kind === 'taxable');
    const noIgst = invoice.lines.every((line) => line.igst.isZero());
    const invoiceType = getInvoiceType(invoice.supplyType, noIgst);

    if (isExport && !invoice.isReturn) {
      const type = noIgst ? 'WOPAY' : 'WPAY';
      const bill = invoice.shippingBill;
      exp.set(type, [
        ...(exp.get(type) ?? []),
        {
          inum: invoice.name,
          idt: gstnDate(invoice.date),
          val: amount(invoice.value),
          ...(bill
            ? {
                ...(bill.port ? { sbpcode: bill.port } : {}),
                sbnum: bill.number,
                sbdt: gstnDate(bill.date),
              }
            : {}),
          itms: byRate(fyo, invoice.lines, 1, true).map((group) => ({
            txval: amount(group.taxable),
            rt: group.rate,
            iamt: amount(group.igst),
            csamt: 0,
          })),
        },
      ]);
    } else if (taxable && !invoice.isReturn) {
      if (registered) {
        const list = b2b.get(invoice.ctin) ?? [];
        list.push({
          inum: invoice.name,
          idt: gstnDate(invoice.date),
          val: amount(invoice.value),
          pos: invoice.pos,
          rchrg: 'N',
          inv_typ: invoiceType,
          itms: items(byRate(fyo, invoice.lines, 1, zeroRated)),
        });
        b2b.set(invoice.ctin, list);
      } else if (isB2CL(invoice)) {
        const list = b2cl.get(invoice.pos) ?? [];
        list.push({
          inum: invoice.name,
          idt: gstnDate(invoice.date),
          val: amount(invoice.value),
          itms: items(byRate(fyo, invoice.lines), true),
        });
        b2cl.set(invoice.pos, list);
      } else {
        addB2cs(invoice);
      }
    } else if (taxable) {
      // Credit note: amounts are negative on the return invoice.
      const original = invoice.returnAgainst
        ? data.originals.get(invoice.returnAgainst)
        : undefined;
      const note = {
        ntty: 'C',
        nt_num: invoice.name,
        nt_dt: gstnDate(invoice.date),
        val: amount(invoice.value.abs()),
      };
      if (isExport) {
        cdnur.push({
          typ: noIgst ? 'EXPWOP' : 'EXPWP',
          ...note,
          itms: items(byRate(fyo, invoice.lines, -1, true), true),
        });
      } else if (registered) {
        const list = cdnr.get(invoice.ctin) ?? [];
        list.push({
          ...note,
          pos: invoice.pos,
          rchrg: 'N',
          inv_typ: invoiceType,
          itms: items(byRate(fyo, invoice.lines, -1, zeroRated)),
        });
        cdnr.set(invoice.ctin, list);
      } else if (original ? original.b2cl : isB2CL(invoice)) {
        cdnur.push({
          typ: 'B2CL',
          ...note,
          pos: invoice.pos,
          itms: items(byRate(fyo, invoice.lines, -1), true),
        });
      } else {
        addB2cs(invoice);
      }
    }

    for (const line of invoice.lines) {
      if (line.kind !== 'taxable' && !zeroRated) {
        const key = `${invoice.inState ? 'INTRA' : 'INTR'}${
          registered ? 'B2B' : 'B2C'
        }`;
        const entry = nil.get(key) ?? {
          nil: zero(),
          expt: zero(),
          ngsup: zero(),
        };
        const field =
          line.kind === 'exempt'
            ? 'expt'
            : line.kind === 'nonGst'
            ? 'ngsup'
            : 'nil';
        entry[field] = entry[field].add(line.taxable);
        nil.set(key, entry);
      }

      // GSTN checks the B2C tab of Table 12 against exports (6A) too.
      const split = registered && !isExport ? hsn.b2b : hsn.b2c;
      const key = `${line.hsn}|${line.uqc}|${line.rate}`;
      const entry = split.get(key) ?? {
        ...line,
        quantity: 0,
        taxable: zero(),
        igst: zero(),
        cgst: zero(),
        sgst: zero(),
      };
      entry.quantity += line.quantity;
      entry.taxable = entry.taxable.add(line.taxable);
      for (const head of heads) {
        entry[head] = entry[head].add(line[head]);
      }
      split.set(key, entry);
    }
  }

  const hsnRows = (split: Map<string, RateTotals & Omit<Gstr1Line, 'kind'>>) =>
    [...split.values()]
      .sort((a, b) => naturalCompare(a.hsn, b.hsn) || a.rate - b.rate)
      .map((row, index) => ({
        num: index + 1,
        hsn_sc: row.hsn,
        desc: row.description,
        uqc: row.uqc,
        qty: row.uqc === 'NA' ? 0 : Math.round(row.quantity * 100) / 100,
        rt: row.rate,
        txval: amount(row.taxable),
        iamt: amount(row.igst),
        camt: amount(row.cgst),
        samt: amount(row.sgst),
        csamt: 0,
      }));

  const json: Record<string, unknown> = {
    gstin,
    fp: DateTime.fromISO(toDate).toFormat('MMyyyy'),
    version: GSTR1_JSON_VERSION,
    hash: 'hash',
  };

  if (b2b.size) {
    json.b2b = [...b2b]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ctin, inv]) => ({ ctin, inv }));
  }
  if (b2cl.size) {
    json.b2cl = [...b2cl]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pos, inv]) => ({ pos, inv }));
  }
  const b2csRows = [...b2cs.values()].filter(
    (row) => !row.taxable.isZero() || heads.some((head) => !row[head].isZero())
  );
  if (b2csRows.length) {
    json.b2cs = b2csRows
      .sort((a, b) => a.pos.localeCompare(b.pos) || a.rate - b.rate)
      .map((row) => {
        const record: Record<string, unknown> = {
          sply_ty: row.inState ? 'INTRA' : 'INTER',
          pos: row.pos,
          typ: 'OE',
          rt: row.rate,
          txval: amount(row.taxable),
        };
        if (row.inState) {
          record.camt = amount(row.cgst);
          record.samt = amount(row.sgst);
        } else {
          record.iamt = amount(row.igst);
        }
        record.csamt = 0;
        return record;
      });
  }
  if (cdnr.size) {
    json.cdnr = [...cdnr]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ctin, nt]) => ({ ctin, nt }));
  }
  if (cdnur.length) {
    json.cdnur = cdnur;
  }
  if (exp.size) {
    json.exp = [...exp]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([exp_typ, inv]) => ({ exp_typ, inv }));
  }
  if (nil.size) {
    json.nil = {
      inv: ['INTRB2B', 'INTRAB2B', 'INTRB2C', 'INTRAB2C']
        .filter((type) => nil.has(type))
        .map((type) => {
          const entry = nil.get(type)!;
          return {
            sply_ty: type,
            nil_amt: amount(entry.nil),
            expt_amt: amount(entry.expt),
            ngsup_amt: amount(entry.ngsup),
          };
        }),
    };
  }
  const hsnB2b = hsnRows(hsn.b2b);
  const hsnB2c = hsnRows(hsn.b2c);
  if (hsnB2b.length || hsnB2c.length) {
    json.hsn = { hsn_b2b: hsnB2b, hsn_b2c: hsnB2c };
  }

  const docIssue = getDocIssue(data);
  if (docIssue.length) {
    json.doc_issue = { doc_det: docIssue };
  }
  return json;
}

function getDocIssue(data: Gstr1Data) {
  const kinds = [
    { doc_num: 1, doc_typ: 'Invoices for outward supply' },
    {
      doc_num: 2,
      doc_typ: 'Invoices for inward supply from unregistered person',
    },
    { doc_num: 5, doc_typ: 'Credit Note' },
  ];
  const all = [
    ...data.invoices.map((inv) => ({
      name: inv.name,
      doc: inv.isReturn ? 5 : 1,
      cancelled: false,
    })),
    ...data.cancelled.map((inv) => ({
      name: inv.name,
      doc: inv.isReturn ? 5 : 1,
      cancelled: true,
    })),
    ...data.selfInvoices.map((inv) => ({ ...inv, doc: 2 })),
  ];

  return kinds
    .map(({ doc_num, doc_typ }) => {
      const bySeries = new Map<string, typeof all>();
      for (const doc of all.filter(({ doc }) => doc === doc_num)) {
        const series = doc.name.replace(/\d+$/, '');
        bySeries.set(series, [...(bySeries.get(series) ?? []), doc]);
      }
      const docs = [...bySeries.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, list], index) => {
          const names = list.map((doc) => doc.name).sort(naturalCompare);
          const cancel = list.filter((doc) => doc.cancelled).length;
          return {
            num: index + 1,
            from: names[0],
            to: names[names.length - 1],
            totnum: list.length,
            cancel,
            net_issue: list.length - cancel,
          };
        });
      return { doc_num, doc_typ, docs };
    })
    .filter(({ docs }) => docs.length);
}

export async function getFullGstr1Json(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<{ json: string; warnings: string[] }> {
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string;
  const data = await getGstr1Data(fyo, fromDate, toDate);
  return {
    json: JSON.stringify(buildGstr1Json(fyo, data, gstin, toDate)),
    warnings: data.warnings,
  };
}
