/**
 * Reads what the e-invoice portal (IRP) gives back for uploaded invoices and
 * attaches the IRN, acknowledgement and signed QR code to the posted sales
 * invoices, in bulk. Posted invoices can't change, so these live in an
 * EInvoiceRecord per invoice, or a SelfInvoiceRecord for a purchase under
 * reverse charge.
 *
 * The portal's bulk results come as JSON (the API response shape, one object
 * per document or an array of them, sometimes wrapped in `data`) or as a
 * spreadsheet saved as CSV. Column names vary, so fields are found by a list
 * of known names, ignoring case, spaces and punctuation. When the document
 * number is missing, it is read from the signed QR code, whose payload the
 * IRP specifies (SellerGstin, BuyerGstin, DocNo, DocTyp, DocDt, TotInvVal,
 * ItemCnt, MainHsnCode, Irn, IrnDt).
 */
import type { Fyo } from 'fyo';
import { ModelNameEnum } from 'models/types';
import qrcode from 'qrcode-generator';
import type { EDocSchemaName } from './eDocuments';

export interface IrpResult {
  docNo: string;
  irn: string;
  ackNo: string;
  ackDate: string;
  signedQrCode: string;
  ewbNo: string;
  ewbDate: string;
  ewbValidTill: string;
  /** ACT or CNL when given */
  status: string;
  /** Error text the portal returned for a rejected document */
  error: string;
  /** Seller GSTIN and invoice value from the signed QR, for checking */
  sellerGstin: string;
  totalValue: number | null;
}

const aliases: Record<
  keyof Omit<IrpResult, 'sellerGstin' | 'totalValue'>,
  string[]
> = {
  docNo: [
    'docno',
    'documentno',
    'documentnumber',
    'invoiceno',
    'invoicenumber',
    'no',
  ],
  irn: ['irn', 'invoicereferencenumber'],
  ackNo: ['ackno', 'acknowledgementno', 'acknowledgementnumber', 'acknumber'],
  ackDate: ['ackdt', 'ackdate', 'acknowledgementdate'],
  signedQrCode: ['signedqrcode', 'qrcode', 'signedqr'],
  ewbNo: ['ewbno', 'ewaybillno', 'ewaybillnumber', 'ewbnumber'],
  ewbDate: ['ewbdt', 'ewbdate', 'ewaybilldate'],
  ewbValidTill: ['ewbvalidtill', 'validtill', 'validupto'],
  status: ['status', 'irnstatus'],
  error: ['error', 'errors', 'errordetails', 'errormessage', 'errormsg'],
};

const normalizeKey = (key: string) =>
  key.toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (value: unknown): string => {
  if (value === null || value === undefined) {
    return '';
  }
  // The API's ErrorDetails is a list of { ErrorCode, ErrorMessage }.
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (entry && typeof entry === 'object') {
          const e = entry as Record<string, unknown>;
          const message = text(e.ErrorMessage ?? e.errorMessage);
          const code = text(e.ErrorCode ?? e.errorCode);
          return message
            ? [code, message].filter(Boolean).join(': ')
            : JSON.stringify(entry);
        }
        return text(entry);
      })
      .filter(Boolean)
      .join('; ');
  }
  return String(value).trim();
};

/** The JSON payload inside a signed JWT (the IRP signs QR and invoice). */
export function decodeJwtPayload(
  token: string
): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) {
    return null;
  }
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
    );
    const payload = JSON.parse(json) as Record<string, unknown>;
    // The IRP puts the QR fields, as a JSON string, under `data`.
    if (typeof payload.data === 'string') {
      return JSON.parse(payload.data) as Record<string, unknown>;
    }
    return payload;
  } catch {
    return null;
  }
}

function fromRecord(record: Record<string, unknown>): IrpResult {
  const byKey = new Map<string, unknown>();
  const collect = (object: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(object)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        collect(value as Record<string, unknown>);
      } else if (!byKey.has(normalizeKey(key))) {
        byKey.set(normalizeKey(key), value);
      }
    }
  };
  collect(record);
  const pick = (field: keyof typeof aliases) => {
    for (const alias of aliases[field]) {
      const value = text(byKey.get(alias));
      if (value) {
        return value;
      }
    }
    return '';
  };

  const result: IrpResult = {
    docNo: pick('docNo'),
    irn: pick('irn'),
    ackNo: pick('ackNo'),
    ackDate: pick('ackDate'),
    signedQrCode: pick('signedQrCode'),
    ewbNo: pick('ewbNo'),
    ewbDate: pick('ewbDate'),
    ewbValidTill: pick('ewbValidTill'),
    status: pick('status'),
    error: pick('error'),
    sellerGstin: '',
    totalValue: null,
  };
  const qr = result.signedQrCode ? decodeJwtPayload(result.signedQrCode) : null;
  if (qr) {
    result.docNo ||= text(qr.DocNo);
    result.irn ||= text(qr.Irn);
    result.sellerGstin = text(qr.SellerGstin).toUpperCase();
    const total = Number(qr.TotInvVal);
    result.totalValue = Number.isFinite(total) ? total : null;
  }
  return result;
}

/** Splits CSV text into rows, honouring quotes. */
function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (quoted) {
      if (char === '"' && content[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && content[i + 1] === '\n') {
        i++;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim()));
}

/** Results in a portal response file, JSON or CSV. */
export function parseIrpResponse(content: string): IrpResult[] {
  const trimmed = content.replace(/^﻿/, '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { data?: unknown }).data)
      ? (parsed as { data: unknown[] }).data
      : [parsed];
    return list
      .filter((item) => item && typeof item === 'object')
      .map((item) => fromRecord(item as Record<string, unknown>));
  }

  const [header, ...rows] = parseCsv(trimmed);
  if (!header) {
    return [];
  }
  return rows.map((cells) =>
    fromRecord(
      Object.fromEntries(header.map((key, i) => [key, cells[i] ?? '']))
    )
  );
}

export interface IrpImportSummary {
  attached: string[];
  /** Document number and why it was not attached */
  skipped: { docNo: string; reason: string }[];
}

const docKey = (value: string) => value.toUpperCase().replace(/\s/g, '');

/** Where an invoice's IRN is kept. */
export function getRecordSchema(schemaName: string) {
  return schemaName === ModelNameEnum.PurchaseInvoice
    ? ModelNameEnum.SelfInvoiceRecord
    : ModelNameEnum.EInvoiceRecord;
}

interface IssuedInvoice {
  schemaName: EDocSchemaName;
  name: string;
  posted: boolean;
  /** In INR, with tax */
  total: number;
}

/** Invoices we issue: sales, and our own for reverse charge purchases. */
async function getIssuedInvoices(fyo: Fyo): Promise<IssuedInvoice[]> {
  const fields = [
    'name',
    'grandTotal',
    'exchangeRate',
    'submitted',
    'cancelled',
  ];
  const invoices: IssuedInvoice[] = [];
  const add = (
    schemaName: EDocSchemaName,
    row: Record<string, unknown>,
    tax = 0
  ) => {
    const value = fyo.pesa((row.grandTotal as string) || 0).abs().float + tax;
    invoices.push({
      schemaName,
      name: String(row.name),
      posted: !!row.submitted && !row.cancelled,
      total: Math.round(value * (Number(row.exchangeRate) || 1) * 100) / 100,
    });
  };

  for (const row of await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields,
  })) {
    add(ModelNameEnum.SalesInvoice, row);
  }

  const purchases = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields,
    filters: { reverseCharge: true },
  });
  const taxes = new Map<string, number>();
  if (purchases.length) {
    for (const row of await fyo.db.getAllRaw(ModelNameEnum.TaxSummary, {
      fields: ['parent', 'amount'],
      filters: {
        parentSchemaName: ModelNameEnum.PurchaseInvoice,
        parent: ['in', purchases.map(({ name }) => String(name))],
      },
    })) {
      const parent = String(row.parent);
      const amount = fyo.pesa((row.amount as string) || 0).abs().float;
      taxes.set(parent, (taxes.get(parent) ?? 0) + amount);
    }
  }
  for (const row of purchases) {
    add(ModelNameEnum.PurchaseInvoice, row, taxes.get(String(row.name)));
  }
  return invoices;
}

/**
 * Attaches each IRN to its posted invoice. When a sale and a purchase have
 * the same number, the signed QR tells them apart (or `only`, when known).
 */
export async function importIrpResults(
  fyo: Fyo,
  results: IrpResult[],
  only?: EDocSchemaName
): Promise<IrpImportSummary> {
  const summary: IrpImportSummary = { attached: [], skipped: [] };
  const companyGstin = text(
    await fyo.getValue(ModelNameEnum.AccountingSettings, 'gstin')
  ).toUpperCase();
  const byKey = new Map<string, IssuedInvoice[]>();
  for (const invoice of await getIssuedInvoices(fyo)) {
    if (!only || invoice.schemaName === only) {
      const key = docKey(invoice.name);
      byKey.set(key, [...(byKey.get(key) ?? []), invoice]);
    }
  }

  for (const result of results) {
    const skip = (reason: string) =>
      summary.skipped.push({ docNo: result.docNo || '?', reason });
    if (!result.irn) {
      skip(result.error || 'no IRN in the response');
      continue;
    }
    const matches = byKey.get(docKey(result.docNo)) ?? [];
    const isSelfInvoice = result.sellerGstin === 'URP';
    const invoice =
      matches.find(
        ({ schemaName }) =>
          (schemaName === ModelNameEnum.PurchaseInvoice) === isSelfInvoice
      ) ?? matches[0];
    if (!invoice) {
      skip('no invoice with this number');
      continue;
    }
    if (!invoice.posted) {
      skip('the invoice is not posted');
      continue;
    }
    if (
      result.sellerGstin &&
      companyGstin &&
      !(
        isSelfInvoice && invoice.schemaName === ModelNameEnum.PurchaseInvoice
      ) &&
      result.sellerGstin !== companyGstin
    ) {
      skip(`seller GSTIN ${result.sellerGstin} is not yours`);
      continue;
    }
    const { name, total } = invoice;
    if (result.totalValue !== null && Math.abs(result.totalValue - total) > 1) {
      skip(
        `IRN is for a value of ${result.totalValue}, the invoice is ${total}`
      );
      continue;
    }

    const recordSchema = getRecordSchema(invoice.schemaName);
    const values = {
      invoice: name,
      irn: result.irn,
      ackNo: result.ackNo,
      ackDate: result.ackDate,
      signedQrCode: result.signedQrCode,
      // Our own reverse charge invoices never have an e-way bill.
      ...(recordSchema === ModelNameEnum.EInvoiceRecord
        ? {
            ewbNo: result.ewbNo,
            ewbDate: result.ewbDate,
            ewbValidTill: result.ewbValidTill,
          }
        : {}),
      irnStatus: result.status || 'ACT',
    };
    if (await fyo.db.exists(recordSchema, name)) {
      const record = await fyo.doc.getDoc(recordSchema, name);
      // A later e-way bill file must not wipe an IRN attached before.
      for (const [key, value] of Object.entries(values)) {
        if (value) {
          await record.set(key, value);
        }
      }
      await record.sync();
    } else {
      await fyo.doc.getNewDoc(recordSchema, { name, ...values }).sync();
    }
    summary.attached.push(name);
  }
  return summary;
}

/** The record attached to an invoice, if any. */
export async function getEInvoiceRecord(
  fyo: Fyo,
  invoice: string,
  schemaName: string = ModelNameEnum.SalesInvoice
) {
  const recordSchema = getRecordSchema(schemaName);
  if (
    !fyo.schemaMap[recordSchema] ||
    !(await fyo.db.exists(recordSchema, invoice))
  ) {
    return null;
  }
  const [row] = await fyo.db.getAllRaw(recordSchema, {
    fields: [
      'irn',
      'ackNo',
      'ackDate',
      'signedQrCode',
      ...(recordSchema === ModelNameEnum.EInvoiceRecord
        ? ['ewbNo', 'ewbDate', 'ewbValidTill']
        : []),
      'irnStatus',
    ],
    filters: { name: invoice },
  });
  return row
    ? (Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, text(value)])
      ) as Record<string, string>)
    : null;
}

/** IRN, acknowledgement and the signed QR code as an image, for printing. */
export async function getEInvoicePrintValues(
  fyo: Fyo,
  invoice: string,
  schemaName: string = ModelNameEnum.SalesInvoice
) {
  const record = await getEInvoiceRecord(fyo, invoice, schemaName);
  if (!record?.irn || record.irnStatus === 'CNL') {
    return null;
  }
  let qr = '';
  if (record.signedQrCode) {
    try {
      const code = qrcode(0, 'L');
      code.addData(record.signedQrCode);
      code.make();
      qr = code.createDataURL(2, 4);
    } catch {
      qr = '';
    }
  }
  return {
    irn: record.irn,
    ackNo: record.ackNo,
    ackDate: record.ackDate,
    ewbNo: record.ewbNo ?? '',
    qr,
  };
}
