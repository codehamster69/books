/**
 * Reads the GSTR-2B JSON file downloaded from the GST portal (Returns →
 * GSTR-2B → Download JSON). Only the sections that carry supplier documents
 * matched against the books are read: B2B invoices, credit/debit notes, their
 * amendments, and bills of entry for imports. Amounts become exact decimal strings.
 */
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';

export type Gstr2bSection = 'B2B' | 'B2BA' | 'CDNR' | 'CDNRA' | 'IMPG';
export type Gstr2bDocType =
  | 'Invoice'
  | 'Credit Note'
  | 'Debit Note'
  | 'Bill of Entry';

export interface Gstr2bTaxes {
  taxable: string;
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
}

export interface Gstr2bDocument extends Gstr2bTaxes {
  section: Gstr2bSection;
  docType: Gstr2bDocType;
  /** Supplier GSTIN; for a bill of entry, the port code */
  gstin: string;
  tradeName: string;
  number: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** Document value as printed by the supplier */
  value: string;
  reverseCharge: boolean;
  /** "Y" when the portal says ITC is available */
  itcAvailable: boolean;
  /** Reason when ITC is not available, as given by the portal */
  itcReason: string;
  /** For amendments: the original document number and date */
  originalNumber?: string;
  originalDate?: string;
  /** Supplier's filing period, `MMYYYY` */
  supplierPeriod: string;
}

export interface Gstr2bFile {
  /** Recipient GSTIN (yours) */
  gstin: string;
  /** Return period, `MMYYYY` */
  period: string;
  documents: Gstr2bDocument[];
}

type Json = Record<string, unknown>;

const scale = DEFAULT_MONEY_SCALE;

function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function list(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(object) : [];
}

function text(value: unknown) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function units(value: unknown) {
  if (value === undefined || value === null || value === '') {
    return 0n;
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`GSTR-2B: "${String(value)}" is not an amount`);
  }
  return unitsFromDecimal(value, scale);
}

/** Portal dates are `DD-MM-YYYY`. */
export function parsePortalDate(value: unknown) {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text(value));
  if (!match) {
    throw new Error(`GSTR-2B: "${text(value)}" is not a DD-MM-YYYY date`);
  }
  return `${match[3]}-${match[2]}-${match[1]}`;
}

const heads = ['igst', 'cgst', 'sgst', 'cess'] as const;

/**
 * Document totals. Newer files carry them on the document; older ones only
 * on items, so items are summed when the document has none.
 */
function taxes(doc: Json): Gstr2bTaxes {
  const items = list(doc.items);
  const hasTotals =
    doc.txval !== undefined || heads.some((h) => doc[h] !== undefined);
  const sum = (field: string) =>
    hasTotals || !items.length
      ? units(doc[field])
      : items.reduce((total, item) => total + units(item[field]), 0n);
  return {
    taxable: unitsToDecimal(sum('txval'), scale),
    igst: unitsToDecimal(sum('igst'), scale),
    cgst: unitsToDecimal(sum('cgst'), scale),
    sgst: unitsToDecimal(sum('sgst'), scale),
    cess: unitsToDecimal(sum('cess'), scale),
  };
}

function common(supplier: Json, doc: Json) {
  return {
    gstin: text(supplier.ctin).toUpperCase(),
    tradeName: text(supplier.trdnm),
    supplierPeriod: text(supplier.supprd),
    date: parsePortalDate(doc.dt),
    value: unitsToDecimal(units(doc.val), scale),
    reverseCharge: text(doc.rev).toUpperCase() === 'Y',
    itcAvailable: text(doc.itcavl).toUpperCase() !== 'N',
    itcReason: text(doc.rsn),
    ...taxes(doc),
  };
}

export function parseGstr2b(json: unknown): Gstr2bFile {
  const root = object(json);
  const data = object(root.data ?? root);
  const docdata = object(data.docdata);
  if (!data.rtnprd && !data.docdata) {
    throw new Error(
      'This is not a GSTR-2B file. Download the JSON from the GST portal under Returns, GSTR-2B.'
    );
  }

  const documents: Gstr2bDocument[] = [];
  for (const [section, key] of [
    ['B2B', 'b2b'],
    ['B2BA', 'b2ba'],
  ] as const) {
    for (const supplier of list(docdata[key])) {
      for (const inv of list(supplier.inv)) {
        documents.push({
          section,
          docType: 'Invoice',
          number: text(inv.inum),
          ...common(supplier, inv),
          ...(section === 'B2BA'
            ? {
                originalNumber: text(inv.oinum),
                originalDate: inv.oidt ? parsePortalDate(inv.oidt) : undefined,
              }
            : {}),
        });
      }
    }
  }

  for (const [section, key] of [
    ['CDNR', 'cdnr'],
    ['CDNRA', 'cdnra'],
  ] as const) {
    for (const supplier of list(docdata[key])) {
      for (const note of list(supplier.nt)) {
        documents.push({
          section,
          docType:
            text(note.typ).toUpperCase() === 'D' ? 'Debit Note' : 'Credit Note',
          number: text(note.ntnum),
          ...common(supplier, note),
          ...(section === 'CDNRA'
            ? {
                originalNumber: text(note.ontnum),
                originalDate: note.ontdt
                  ? parsePortalDate(note.ontdt)
                  : undefined,
              }
            : {}),
        });
      }
    }
  }

  // Goods from abroad, and from SEZ units, which are listed by supplier.
  const entries = [
    ...list(docdata.impg),
    ...list(docdata.impgsez).flatMap((supplier) =>
      list(supplier.boe).map((entry) => ({
        ...entry,
        trdnm: supplier.trdnm,
      }))
    ),
  ] as Json[];
  for (const entry of entries) {
    documents.push({
      ...common({}, { ...entry, dt: entry.boedt }),
      section: 'IMPG',
      docType: 'Bill of Entry',
      gstin: text(entry.portcode).toUpperCase(),
      tradeName: text(entry.trdnm),
      number: text(entry.boenum),
    });
  }

  return {
    gstin: text(data.gstin).toUpperCase(),
    period: text(data.rtnprd),
    documents,
  };
}
