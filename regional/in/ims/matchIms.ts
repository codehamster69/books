/**
 * Compares IMS records with the purchase bills in the books, using the
 * GSTR-2B matcher: IMS records are turned into GSTR-2B documents first.
 *
 * Ledra has no separate "supplier's debit note", so one is entered as a
 * purchase bill and is matched as an invoice.
 */
import { DateTime } from 'luxon';
import {
  BookPurchaseDocument,
  reconcileGstr2b,
  ReconciliationOptions,
} from '../gstr2b/matchGstr2b';
import type { Gstr2bDocument, Gstr2bSection } from '../gstr2b/parseGstr2b';
import type { ImsRecord, ImsSection } from './parseIms';

export type ImsMatchStatus =
  | 'Matched'
  | 'Mismatch'
  | 'Probable'
  | 'Missing in books'
  | 'Replaced';

export const imsMatchStatuses: ImsMatchStatus[] = [
  'Matched',
  'Mismatch',
  'Probable',
  'Missing in books',
  'Replaced',
];

export interface ImsMatch {
  status: ImsMatchStatus;
  book?: BookPurchaseDocument;
  differences: string[];
}

const sections: Record<ImsSection, Gstr2bSection> = {
  b2b: 'B2B',
  b2ba: 'B2BA',
  b2bdn: 'CDNR',
  b2bdna: 'CDNRA',
  b2bcn: 'CDNR',
  b2bcna: 'CDNRA',
  ecom: 'B2B',
  ecoma: 'B2BA',
};

function toDocument(record: ImsRecord): Gstr2bDocument {
  return {
    section: sections[record.section],
    docType: record.docType === 'Credit Note' ? 'Credit Note' : 'Invoice',
    gstin: record.gstin,
    tradeName: record.tradeName,
    number: record.number,
    date: record.date,
    value: record.value,
    taxable: record.taxable,
    igst: record.igst,
    cgst: record.cgst,
    sgst: record.sgst,
    cess: record.cess,
    reverseCharge: false,
    itcAvailable: true,
    itcReason: '',
    originalNumber: record.originalNumber || undefined,
    originalDate: record.originalDate || undefined,
    supplierPeriod: record.period,
  };
}

/** Keyed by record id. */
export function matchIms(
  records: ImsRecord[],
  books: BookPurchaseDocument[],
  options?: ReconciliationOptions
): Map<string, ImsMatch> {
  const documents = records.map(toDocument);
  const rows = reconcileGstr2b(documents, books, options);
  const byDocument = new Map(rows.map((row) => [row.portal, row]));
  return new Map(
    records.map((record, i): [string, ImsMatch] => {
      const row = byDocument.get(documents[i]);
      // The matcher drops a document amended later in the same file.
      if (!row || row.status === 'Missing in GSTR-2B') {
        return [record.id, { status: 'Replaced', differences: [] }];
      }
      const { status, book, differences } = row;
      return [record.id, { status, book, differences }];
    })
  );
}

/**
 * Posting dates to read bills from. Bills are posted on or after the
 * supplier's date, often much later (and old pending records stay in IMS), so
 * the range starts a month before the oldest document and runs up to today.
 */
export function imsBookRange(records: ImsRecord[], today: string) {
  const dates = records
    .flatMap((r) => [r.date, r.originalDate])
    .filter(Boolean)
    .sort();
  const shift = (date: string, days: number) =>
    DateTime.fromISO(date).plus({ days }).toISODate()!;
  const last = dates.at(-1);
  const end = last ? shift(last, 31) : today;
  return {
    fromDate: shift(dates[0] ?? today, -31),
    toDate: end > today ? end : today,
  };
}
