/**
 * Collects what e-invoice and e-way bill files need about each sales
 * invoice: seller, buyer, addresses and exact per-line amounts. Line amounts
 * come from the GSTR-1 line split (taxable value after discounts and the
 * tax actually posted), so these files always agree with GSTR-1.
 *
 * It does the same for purchases under reverse charge from suppliers without
 * a GSTIN: the buyer issues that invoice, and from 1 January 2027 it needs an
 * IRN too (Notification 04/2026-Central Tax).
 */
import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import type { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import { getStateCode, resolveStateName } from 'regional/in/gst-rules';
import { getCountryCode, SupplyType } from 'regional/in/gstSupply';
import type { BaseGSTR } from 'reports/GoodsAndServiceTax/BaseGSTR';
import { GSTR1 } from 'reports/GoodsAndServiceTax/GSTR1';
import { GSTR2 } from 'reports/GoodsAndServiceTax/GSTR2';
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
  /** ISO country code, or '' when not set */
  country: string;
}

export interface EDocLine extends Gstr1Line {
  itemName: string;
  /** Price per unit before discounts (absolute) */
  unitPrice: Money;
  /** True for services (SAC codes start with 99) */
  isService: boolean;
}

/** Supply types in the e-invoice schema */
export type EInvoiceSupplyType =
  | 'B2B'
  | 'SEZWP'
  | 'SEZWOP'
  | 'EXPWP'
  | 'EXPWOP'
  | 'DEXP'
  | 'RCMDOM'
  | 'RCMIMP';

export type EDocSchemaName =
  | ModelNameEnum.SalesInvoice
  | ModelNameEnum.PurchaseInvoice;

export interface EDocument {
  schemaName: EDocSchemaName;
  name: string;
  supplyType: EInvoiceSupplyType;
  /** For exports, as far as known */
  export?: {
    shippingBillNo: string;
    /** `YYYY-MM-DD` or '' */
    shippingBillDate: string;
    port: string;
    /** Currency of the invoice when it is not INR */
    currency: string;
    country: string;
  };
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
  /** Grand total with tax, in INR (absolute) */
  total: Money;
  /** Charges outside the lines, such as TCS (absolute) */
  otherCharges?: Money;
  /** For credit notes: the invoice they return against */
  original?: { name: string; date: string };
  /** Problems that would make the portal reject the document */
  problems: string[];
}

/** First document date the e-invoice portal takes for reverse charge. */
export const RCM_EINVOICE_FROM = '2026-12-15';
/** From this date those e-invoices are mandatory above the turnover limit. */
export const RCM_EINVOICE_MANDATORY_FROM = '2027-01-01';

/** State and PIN codes the portals use for addresses outside India */
const ABROAD_STATE = '96';
const ABROAD_PIN = '999999';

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
      'country',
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
    country: getCountryCode(address?.country),
  };
}

/** A party outside India, coded as the portals want it. */
function toAbroad(party: EDocParty): EDocParty {
  return { ...party, gstin: '', stateCode: ABROAD_STATE, pin: ABROAD_PIN };
}

function abroadProblems(label: string, party: EDocParty) {
  return !party.country || party.country === 'IN'
    ? [`${label} address needs a country outside India`]
    : [];
}

function getEInvoiceSupplyType(
  supplyType: SupplyType,
  hasTax: boolean
): EInvoiceSupplyType {
  if (supplyType === 'Export') {
    return hasTax ? 'EXPWP' : 'EXPWOP';
  }
  if (supplyType === 'SEZ') {
    return hasTax ? 'SEZWP' : 'SEZWOP';
  }
  return supplyType === 'Deemed Export' ? 'DEXP' : 'B2B';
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

async function getCompany(fyo: Fyo): Promise<EDocParty> {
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
  const company = partyFrom(companyGstin, companyName, companyAddress, '');
  company.phone ||= String(printSettings.phone ?? '').replace(/\D/g, '');
  company.email ||= String(printSettings.email ?? '');
  return company;
}

/** What sales and self-invoices have in common. */
async function toEDocument(
  fyo: Fyo,
  report: BaseGSTR,
  doc: Invoice,
  items: Awaited<ReturnType<typeof loadItems>>,
  company: EDocParty
) {
  const row = report.getGstrRowFromDoc(doc, company.gstin);
  const party = report._partyMap.get(doc.party!)!;
  const partyDetails = partyFrom(
    party.gstin ?? '',
    doc.party!,
    await getAddress(fyo, party.address),
    row.place
  );
  // The portals want rupees; bills may be in another currency.
  const exchangeRate = doc.exchangeRate ?? 1;
  const inRupees = (value: Money | undefined) =>
    (value ?? fyo.pesa(0)).abs().mul(exchangeRate);
  const gstLines = await getGstr1Lines(fyo, doc, items);
  const lines = gstLines.map((line, index): EDocLine => {
    const item = doc.items![index];
    return {
      ...line,
      itemName: String(item.item ?? ''),
      unitPrice: inRupees(item.rate),
      isService: line.hsn.startsWith('99'),
    };
  });

  const document: Omit<
    EDocument,
    'seller' | 'buyer' | 'placeOfSupply' | 'supplyType'
  > = {
    schemaName: doc.schemaName as EDocSchemaName,
    name: doc.name!,
    date: DateTime.fromJSDate(doc.date!).toISODate()!,
    docType: doc.isReturn ? 'CRN' : 'INV',
    inState: row.inState,
    lines,
    discountAfterTax: doc.discountAfterTax
      ? inRupees(doc.getInvoiceDiscountAmount())
      : fyo.pesa(0),
    total: inRupees(doc.grandTotal),
    // Worked out in company currency already
    otherCharges:
      (doc.get('tcsAmount') as Money | undefined)?.abs() ?? fyo.pesa(0),
    problems: [
      ...(docNoPattern.test(doc.name!)
        ? []
        : [
            `Document number "${doc.name!}" must be at most 16 characters of A-Z, 0-9, / and -, not starting with 0`,
          ]),
      ...lines
        .filter((line) => !/^\d{4}(\d{2}(\d{2})?)?$/.test(line.hsn))
        .map((line) => `Item "${line.itemName}" has no valid HSN/SAC code`),
    ],
  };

  if (doc.isReturn && doc.returnAgainst) {
    const date = await fyo.getValue(doc.schemaName, doc.returnAgainst, 'date');
    document.original = {
      name: doc.returnAgainst,
      date: date instanceof Date ? DateTime.fromJSDate(date).toISODate()! : '',
    };
  }
  return { row, party: partyDetails, document };
}

const itemNames = (docs: Invoice[]) =>
  docs.flatMap((doc) => (doc.items ?? []).map((item) => item.item ?? ''));

/**
 * Posted sales invoices and credit notes dated between the two dates. By
 * default only exports and those to GST-registered buyers, which are the
 * documents that need an IRN; e-way bills also cover unregistered buyers.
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
  const seller = await getCompany(fyo);

  const docs = (await report.loadInvoiceDocs()).filter(
    (doc) =>
      includeUnregistered ||
      doc.get('supplyType') === 'Export' ||
      report._partyMap.get(doc.party!)?.gstin
  );
  const items = await loadItems(fyo, itemNames(docs));

  const documents: EDocument[] = [];
  for (const doc of docs) {
    const { row, party, document } = await toEDocument(
      fyo,
      report,
      doc,
      items,
      seller
    );
    const isExport = row.supplyType === 'Export';
    const buyer = isExport ? toAbroad(party) : party;
    const shippingBillDate = doc.get('shippingBillDate') as Date | undefined;
    documents.push({
      ...document,
      supplyType: getEInvoiceSupplyType(
        row.supplyType,
        document.lines.some((line) => !line.igst.isZero())
      ),
      ...(isExport
        ? {
            export: {
              shippingBillNo: String(doc.get('shippingBillNo') ?? '').trim(),
              shippingBillDate: shippingBillDate
                ? DateTime.fromJSDate(shippingBillDate).toISODate()!
                : '',
              port: String(doc.get('portCode') ?? '')
                .trim()
                .toUpperCase(),
              currency:
                doc.currency && doc.currency !== 'INR' ? doc.currency : '',
              country: buyer.country,
            },
          }
        : {}),
      seller,
      buyer,
      placeOfSupply: isExport
        ? ABROAD_STATE
        : getStateCode(row.place) ?? buyer.stateCode,
      problems: [
        ...document.problems,
        ...partyProblems('Seller', seller),
        ...partyProblems('Buyer', buyer),
        ...(isExport ? abroadProblems('Buyer', buyer) : []),
      ],
    });
  }

  return documents;
}

/**
 * Posted purchases under reverse charge from suppliers without a GSTIN, as
 * the invoices we issue to ourselves for them. The supplier stays the seller.
 */
export async function getSelfInvoiceDocuments(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<EDocument[]> {
  const report = new GSTR2(fyo);
  report.fromDate = fromDate;
  report.toDate = toDate;
  const buyer = await getCompany(fyo);

  const docs = (await report.loadInvoiceDocs()).filter(
    (doc) =>
      doc.get('reverseCharge') && !report._partyMap.get(doc.party!)?.gstin
  );
  const items = await loadItems(fyo, itemNames(docs));

  const documents: EDocument[] = [];
  for (const doc of docs) {
    const { party, document } = await toEDocument(
      fyo,
      report,
      doc,
      items,
      buyer
    );
    const isImport = report._partyMap.get(doc.party!)?.gstType === 'Overseas';
    const seller = isImport ? toAbroad(party) : party;
    // The supplier is not owed the tax, but the invoice value includes it.
    const total = document.lines.reduce(
      (sum, line) =>
        sum.add(line.igst.abs()).add(line.cgst.abs()).add(line.sgst.abs()),
      document.total
    );
    documents.push({
      ...document,
      supplyType: isImport ? 'RCMIMP' : 'RCMDOM',
      seller,
      buyer,
      placeOfSupply: buyer.stateCode,
      total,
      problems: [
        ...document.problems,
        ...(document.date < RCM_EINVOICE_FROM
          ? [
              'The portal takes reverse charge e-invoices dated 15 December 2026 or later',
            ]
          : []),
        ...partyProblems('Supplier', seller),
        ...partyProblems('Buyer', buyer),
        ...(isImport ? abroadProblems('Supplier', seller) : []),
        ...(isImport && document.lines.some((line) => !line.isService)
          ? ['Only services from abroad need a reverse charge e-invoice']
          : []),
      ],
    });
  }
  return documents;
}
