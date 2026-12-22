/**
 * Reconciles GSTR-2B (what suppliers reported) with purchase invoices and
 * purchase returns in the books, so input tax credit is claimed only on
 * documents the supplier has filed, with the right amounts.
 *
 * Documents pair on supplier GSTIN + kind (invoice, or note) + document
 * number, compared on letters and digits only ("INV/001" equals "inv-1").
 * Paired documents are checked head by head: taxable value, IGST, CGST,
 * SGST and cess must agree within a tolerance (portal values are rounded),
 * and the dates must agree. What is left is offered as a probable match when
 * the GSTIN, kind and every amount agree and the dates are within 30 days.
 */
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';
import type { Gstr2bDocType, Gstr2bDocument, Gstr2bTaxes } from './parseGstr2b';

export interface BookPurchaseDocument extends Gstr2bTaxes {
  /** Name in Ledra of the PurchaseInvoice, or of the BillOfEntry */
  name: string;
  party: string;
  gstin: string;
  /** A purchase return is the supplier's credit note */
  docType: Gstr2bDocType;
  /** Supplier's document number (falls back to the Ledra name) */
  number: string;
  /** `YYYY-MM-DD`, supplier's document date (falls back to posting date) */
  date: string;
}

export type ReconciliationStatus =
  | 'Matched'
  | 'Mismatch'
  | 'Probable'
  | 'Missing in books'
  | 'Missing in GSTR-2B';

export interface ReconciliationRow {
  status: ReconciliationStatus;
  portal?: Gstr2bDocument;
  book?: BookPurchaseDocument;
  /** What differs, for example "CGST: GSTR-2B 900.00, books 810.00" */
  differences: string[];
}

export interface ReconciliationOptions {
  /** Largest difference per tax head still treated as equal, in rupees */
  tolerance?: string;
  /** Days apart a probable match may be */
  probableDays?: number;
}

const scale = DEFAULT_MONEY_SCALE;
export const statuses: ReconciliationStatus[] = [
  'Matched',
  'Mismatch',
  'Probable',
  'Missing in books',
  'Missing in GSTR-2B',
];
const heads: [keyof Gstr2bTaxes, string][] = [
  ['taxable', 'Taxable value'],
  ['igst', 'IGST'],
  ['cgst', 'CGST'],
  ['sgst', 'SGST'],
  ['cess', 'Cess'],
];

/**
 * Upper case, leading zeros dropped from every run of digits, then only
 * letters and digits kept: "inv/001" and "INV-1" both give "INV1".
 */
export function normalizeDocumentNumber(number: string) {
  return number
    .toUpperCase()
    .replace(/\d+/g, (digits) => digits.replace(/^0+(?=\d)/, ''))
    .replace(/[^A-Z0-9]/g, '');
}

function kind(docType: Gstr2bDocType) {
  return docType === 'Invoice' ? 'Invoice' : 'Note';
}

function key(gstin: string, docType: Gstr2bDocType, number: string) {
  return `${gstin.toUpperCase()}\u0000${kind(
    docType
  )}\u0000${normalizeDocumentNumber(number)}`;
}

function abs(value: bigint) {
  return value < 0n ? -value : value;
}

function money(value: bigint) {
  return unitsToDecimal(value, scale).replace(/(\.\d\d)\d*$/, '$1');
}

function compare(
  portal: Gstr2bDocument,
  book: BookPurchaseDocument,
  tolerance: bigint
) {
  const differences: string[] = [];
  if (portal.docType !== book.docType) {
    differences.push(`Type: GSTR-2B ${portal.docType}, books ${book.docType}`);
  }
  for (const [field, label] of heads) {
    // Books store returns as negative amounts; the portal never does.
    const a = abs(unitsFromDecimal(portal[field], scale));
    const b = abs(unitsFromDecimal(book[field], scale));
    if (abs(a - b) > tolerance) {
      differences.push(`${label}: GSTR-2B ${money(a)}, books ${money(b)}`);
    }
  }
  if (portal.date !== book.date) {
    differences.push(`Date: GSTR-2B ${portal.date}, books ${book.date}`);
  }
  return differences;
}

function days(a: string, b: string) {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

export function reconcileGstr2b(
  portalDocuments: Gstr2bDocument[],
  bookDocuments: BookPurchaseDocument[],
  { tolerance = '1', probableDays = 30 }: ReconciliationOptions = {}
): ReconciliationRow[] {
  const limit = unitsFromDecimal(tolerance, scale);
  const books = new Map<string, BookPurchaseDocument[]>();
  for (const book of bookDocuments) {
    const k = key(book.gstin, book.docType, book.number);
    books.set(k, [...(books.get(k) ?? []), book]);
  }

  // An amendment (B2BA, CDNRA) replaces the original document, which the
  // books may still carry under either number.
  const ordered = [...portalDocuments].sort(
    (a, b) => Number(!a.originalNumber) - Number(!b.originalNumber)
  );
  const replaced = new Set(
    portalDocuments
      .filter((doc) => doc.originalNumber)
      .map((doc) => key(doc.gstin, doc.docType, doc.originalNumber!))
  );

  const used = new Set<BookPurchaseDocument>();
  const rows: ReconciliationRow[] = [];
  const unmatchedPortal: Gstr2bDocument[] = [];
  const take = (k: string) => {
    const book = books.get(k)?.find((candidate) => !used.has(candidate));
    if (book) {
      used.add(book);
    }
    return book;
  };

  for (const portal of ordered) {
    if (
      !portal.originalNumber &&
      replaced.has(key(portal.gstin, portal.docType, portal.number))
    ) {
      continue;
    }
    const book =
      take(key(portal.gstin, portal.docType, portal.number)) ??
      (portal.originalNumber
        ? take(key(portal.gstin, portal.docType, portal.originalNumber))
        : undefined);
    if (!book) {
      unmatchedPortal.push(portal);
      continue;
    }
    const differences = compare(portal, book, limit);
    rows.push({
      status: differences.length ? 'Mismatch' : 'Matched',
      portal,
      book,
      differences,
    });
  }

  for (const portal of unmatchedPortal) {
    const book = bookDocuments.find(
      (candidate) =>
        !used.has(candidate) &&
        candidate.gstin.toUpperCase() === portal.gstin &&
        kind(candidate.docType) === kind(portal.docType) &&
        days(candidate.date, portal.date) <= probableDays &&
        compare(portal, { ...candidate, date: portal.date }, limit).length === 0
    );
    if (book) {
      used.add(book);
      rows.push({
        status: 'Probable',
        portal,
        book,
        differences: [
          `Number: GSTR-2B ${portal.number}, books ${book.number}`,
          ...(portal.date !== book.date
            ? [`Date: GSTR-2B ${portal.date}, books ${book.date}`]
            : []),
        ],
      });
    } else {
      rows.push({ status: 'Missing in books', portal, differences: [] });
    }
  }

  for (const book of bookDocuments) {
    if (!used.has(book)) {
      rows.push({ status: 'Missing in GSTR-2B', book, differences: [] });
    }
  }

  // Stable sort keeps file order within each status.
  return rows.sort(
    (a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status)
  );
}

export interface ReconciliationSummary {
  status: ReconciliationStatus;
  count: number;
  /** Tax (IGST + CGST + SGST + cess) on the GSTR-2B side */
  portalTax: string;
  /** Tax on the books side */
  bookTax: string;
}

export function summarizeReconciliation(rows: ReconciliationRow[]) {
  const tax = (doc?: Gstr2bTaxes) =>
    doc
      ? heads
          .slice(1)
          .reduce(
            (total, [field]) =>
              total + abs(unitsFromDecimal(doc[field], scale)),
            0n
          )
      : 0n;
  return statuses.map((status): ReconciliationSummary => {
    const matching = rows.filter((row) => row.status === status);
    return {
      status,
      count: matching.length,
      portalTax: unitsToDecimal(
        matching.reduce((total, row) => total + tax(row.portal), 0n),
        scale
      ),
      bookTax: unitsToDecimal(
        matching.reduce((total, row) => total + tax(row.book), 0n),
        scale
      ),
    };
  });
}
