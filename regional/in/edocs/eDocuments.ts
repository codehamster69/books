/**
 * Collects what e-invoice and e-way bill files need about each sales
 * invoice: seller, buyer, addresses and exact per-line amounts. Line amounts
 * come from the GSTR-1 line split (taxable value after discounts and the
 * tax actually posted), so these files always agree with GSTR-1.
 */
import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import { getStateCode, resolveStateName } from 'regional/in/gst-rules';
import { GSTR1 } from 'reports/GoodsAndServiceTax/GSTR1';
import { getGstr1Lines, loadItems } from 'reports/GoodsAndServiceTax/gstr1Json';
import type { Gstr1Line } from 'reports/GoodsAndServiceTax/gstr1Json';

export interface EDocParty {
  gstin: string;
  legalName: string;
  address1: string;
  address2: string;
  city: string;
  /** 6 digits, or '' when missing */
  pin: string;
  /** Two-digit GST state code, or '' when unknown */
  stateCode: string;
  phone: string;
  email: string;
}

export interface EDocLine extends Gstr1Line {
  itemName: string;
  /** Price per unit before discounts (absolute) */
  unitPrice: Money;
  /** True for services (SAC codes start with 99) */
  isService: boolean;
}

export interface EDocument {
  name: string;
  /** `YYYY-MM-DD` */
  date: string;
  docType: 'INV' | 'CRN';
  seller: EDocParty;
  buyer: EDocParty;
  /** State code of the place of supply */
  placeOfSupply: string;
  inState: boolean;
  lines: EDocLine[];
  /** Invoice-level discount given after tax (absolute) */
  discountAfterTax: Money;
  /** Grand total (absolute) */
  total: Money;
  /** Charges outside the lines, such as TCS (absolute) */
  otherCharges?: Money;
  /** For credit notes: the invoice they return against */
  original?: { name: string; date: string };
  /** Problems that would make the portal reject the document */
  problems: string[];
}

async function getAddress(fyo: Fyo, name: string | undefined) {
  if (!name) {
    return undefined;
  }
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.Address, {
    fields: [
      'addressLine1',
      'addressLine2',
      'city',
      'state',
      'postalCode',
      'phone',
      'emailAddress',
    ],
    filters: { name },
  });
  return row;
}

function partyFrom(
  gstin: string,
  legalName: string,
  address: Record<string, unknown> | undefined,
  fallbackState: string
): EDocParty {
  const text = (value: unknown) => (value ? String(value).trim() : '');
  const state =
    resolveStateName(address?.state) || resolveStateName(fallbackState);
  return {
    gstin: gstin.toUpperCase(),
    legalName,
    address1: text(address?.addressLine1),
    address2: text(address?.addressLine2),
    city: text(address?.city),
    pin: text(address?.postalCode).replace(/\s/g, ''),
    stateCode: (state && getStateCode(state)) || gstin.slice(0, 2) || '',
    phone: text(address?.phone).replace(/\D/g, ''),
    email: text(address?.emailAddress),
  };
}

const gstinPattern = /^[0-9]{2}[0-9A-Z]{13}$/;
const docNoPattern = /^[A-Z1-9][A-Z0-9/-]{0,15}$/;

function partyProblems(label: string, party: EDocParty) {
  const problems: string[] = [];
  if (party.gstin && !gstinPattern.test(party.gstin)) {
    problems.push(`${label} GSTIN "${party.gstin}" is not valid`);
  }
  if (!party.address1) {
    problems.push(`${label} address line 1 is missing`);
  }
  if (!party.city) {
    problems.push(`${label} city is missing`);
  }
  if (!/^[1-9][0-9]{5}$/.test(party.pin)) {
    problems.push(`${label} PIN code "${party.pin}" is not 6 digits`);
  }
  return problems;
}

/**
 * Posted sales invoices and credit notes dated between the two dates. By
 * default only those to GST-registered buyers, which are the documents that
 * need an IRN; e-way bills also cover unregistered buyers.
 */
export async function getEDocuments(
  fyo: Fyo,
  fromDate: string,
  toDate: string,
  { includeUnregistered = false } = {}
): Promise<EDocument[]> {
  const report = new GSTR1(fyo);
  report.fromDate = fromDate;
  report.toDate = toDate;
  const companyGstin = String(
    (await fyo.getValue(ModelNameEnum.AccountingSettings, 'gstin')) ?? ''
  );
  const companyName = String(
    (await fyo.getValue(ModelNameEnum.AccountingSettings, 'companyName')) ?? ''
  );
  const printSettings = await fyo.doc.getDoc(ModelNameEnum.PrintSettings);
  const companyAddress = await getAddress(
    fyo,
    printSettings.address as string | undefined
  );
  const seller = partyFrom(companyGstin, companyName, companyAddress, '');
  seller.phone ||= String(printSettings.phone ?? '').replace(/\D/g, '');
  seller.email ||= String(printSettings.email ?? '');

  const docs = (await report.loadInvoiceDocs()).filter(
    (doc) => includeUnregistered || report._partyMap.get(doc.party!)?.gstin
  );
  const items = await loadItems(
    fyo,
    docs.flatMap((doc) => (doc.items ?? []).map((item) => item.item ?? ''))
  );

  const documents: EDocument[] = [];
  for (const doc of docs) {
    const row = report.getGstrRowFromDoc(doc, companyGstin);
    const party = report._partyMap.get(doc.party!)!;
    const buyer = partyFrom(
      party.gstin ?? '',
      doc.party!,
      await getAddress(fyo, party.address),
      row.place
    );
    const gstLines = await getGstr1Lines(fyo, doc, items);
    const lines = gstLines.map((line, index): EDocLine => {
      const item = doc.items![index];
      return {
        ...line,
        itemName: String(item.item ?? ''),
        unitPrice: (item.rate ?? fyo.pesa(0)).abs(),
        isService: line.hsn.startsWith('99'),
      };
    });

    const document: EDocument = {
      name: doc.name!,
      date: DateTime.fromJSDate(doc.date!).toISODate()!,
      docType: doc.isReturn ? 'CRN' : 'INV',
      seller,
      buyer,
      placeOfSupply: getStateCode(row.place) ?? buyer.stateCode,
      inState: row.inState,
      lines,
      discountAfterTax: doc.discountAfterTax
        ? doc.getInvoiceDiscountAmount().abs()
        : fyo.pesa(0),
      total: (doc.grandTotal ?? fyo.pesa(0)).abs(),
      otherCharges:
        (doc.get('tcsAmount') as Money | undefined)?.abs() ?? fyo.pesa(0),
      problems: [],
    };

    if (doc.isReturn && doc.returnAgainst) {
      const date = await fyo.getValue(
        ModelNameEnum.SalesInvoice,
        doc.returnAgainst,
        'date'
      );
      document.original = {
        name: doc.returnAgainst,
        date:
          date instanceof Date ? DateTime.fromJSDate(date).toISODate()! : '',
      };
    }

    document.problems = [
      ...(docNoPattern.test(document.name)
        ? []
        : [
            `Document number "${document.name}" must be at most 16 characters of A-Z, 0-9, / and -, not starting with 0`,
          ]),
      ...partyProblems('Seller', seller),
      ...partyProblems('Buyer', buyer),
      ...lines
        .filter((line) => !/^\d{4}(\d{2}(\d{2})?)?$/.test(line.hsn))
        .map((line) => `Item "${line.itemName}" has no valid HSN/SAC code`),
    ];
    documents.push(document);
  }

  return documents;
}
