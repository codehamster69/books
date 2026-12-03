/**
 * Reads the signed QR code printed on GST e-invoices.
 *
 * The IRP (NIC) prints a JWT whose payload carries a JSON string with the
 * seller and buyer GSTIN, document number, type and date, invoice value,
 * item count, main HSN code and the IRN. Decoding it needs no network.
 *
 * The signature is not verified here: that needs the IRP's public key,
 * which should ship as a versioned data file once it is confirmed. Until
 * then the result says `signatureChecked: false` and the user confirms the
 * draft against the paper bill.
 */

export interface EInvoiceQrData {
  kind: 'einvoice';
  sellerGstin: string;
  buyerGstin: string;
  docNo: string;
  /** INV (invoice), CRN (credit note) or DBN (debit note) */
  docType: string;
  /** ISO date, yyyy-mm-dd */
  docDate: string;
  totalValue: number;
  itemCount: number | null;
  mainHsnCode: string;
  irn: string;
  irnDate: string;
  signatureChecked: false;
}

export interface UpiQrData {
  kind: 'upi';
  payeeVpa: string;
  payeeName: string;
  amount: number | null;
  note: string;
}

export type BillQrData = EInvoiceQrData | UpiQrData;

function base64UrlDecode(part: string): string {
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  if (typeof atob === 'function') {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(padded, 'base64').toString('utf8');
}

/** "25/03/2026" -> "2026-03-25" */
function toIsoDate(value: string): string {
  const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value.trim());
  if (!match) {
    return value.trim().slice(0, 10);
  }
  const [, d, m, y] = match;
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

function fromPayload(data: Record<string, unknown>): EInvoiceQrData | null {
  const get = (key: string) => {
    const value = data[key];
    return value === undefined || value === null ? '' : String(value).trim();
  };
  if (!get('SellerGstin') || !get('DocNo')) {
    return null;
  }
  const itemCount = Number(get('ItemCnt'));
  return {
    kind: 'einvoice',
    sellerGstin: get('SellerGstin').toUpperCase(),
    buyerGstin: get('BuyerGstin').toUpperCase(),
    docNo: get('DocNo'),
    docType: get('DocTyp') || 'INV',
    docDate: toIsoDate(get('DocDt')),
    totalValue: Number(get('TotInvVal')) || 0,
    itemCount: Number.isFinite(itemCount) && get('ItemCnt') ? itemCount : null,
    mainHsnCode: get('MainHsnCode'),
    irn: get('Irn'),
    irnDate: get('IrnDt'),
    signatureChecked: false,
  };
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseEInvoiceQr(text: string): EInvoiceQrData | null {
  const trimmed = text.trim();

  // Some billing software prints the plain JSON instead of the JWT.
  const direct = parseJson(trimmed);
  if (direct) {
    return fromPayload(direct);
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    return null;
  }
  let payload: Record<string, unknown> | null;
  try {
    payload = parseJson(base64UrlDecode(parts[1]));
  } catch {
    return null;
  }
  if (!payload) {
    return null;
  }
  // The IRP nests the invoice fields as a JSON string under "data".
  const inner =
    typeof payload.data === 'string' ? parseJson(payload.data) : payload;
  return inner ? fromPayload(inner) : null;
}

/** UPI payment QR codes printed on B2C bills: upi://pay?pa=...&am=... */
export function parseUpiQr(text: string): UpiQrData | null {
  const trimmed = text.trim();
  if (!/^upi:\/\/pay\?/i.test(trimmed)) {
    return null;
  }
  const params = new URLSearchParams(trimmed.slice(trimmed.indexOf('?') + 1));
  const amount = Number(params.get('am'));
  return {
    kind: 'upi',
    payeeVpa: params.get('pa') ?? '',
    payeeName: params.get('pn') ?? '',
    amount: params.get('am') && Number.isFinite(amount) ? amount : null,
    note: params.get('tn') ?? '',
  };
}

export function parseBillQr(text: string): BillQrData | null {
  return parseEInvoiceQr(text) ?? parseUpiQr(text);
}
