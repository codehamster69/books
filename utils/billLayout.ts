/**
 * Pure helpers for the GST bill layout: per-line GST split, the HSN-wise tax
 * summary printed under Indian tax invoices, copy labels and the UPI payment
 * link encoded in the bill's QR code. No database access, so they can be
 * tested on their own.
 */

export type GstKind = 'cgst' | 'sgst' | 'igst' | 'cess' | 'other';

export type GstLineInput = {
  hsnCode?: string;
  /** Taxable value of the line, after line discount. */
  taxable: number;
  /** Tax rows from the line's tax template. */
  taxes: { account: string; rate: number }[];
};

export type GstLine = {
  hsnCode: string;
  taxable: number;
  gstRate: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  totalTax: number;
};

export type HsnSummaryRow = GstLine;

export function getGstKind(account: string): GstKind {
  const name = account.trim().toUpperCase();
  if (name.startsWith('CGST')) return 'cgst';
  if (name.startsWith('SGST') || name.startsWith('UTGST')) return 'sgst';
  if (name.startsWith('IGST')) return 'igst';
  if (name.includes('CESS')) return 'cess';
  return 'other';
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/*
 * Amounts stay unrounded, as the invoice's own tax totals do, and are
 * rounded once when formatted for print. Rounding each line first would
 * make the HSN summary disagree with the invoice by a paisa.
 */

export function getGstLine({ hsnCode, taxable, taxes }: GstLineInput): GstLine {
  const line: GstLine = {
    hsnCode: hsnCode ?? '',
    taxable,
    gstRate: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    cess: 0,
    totalTax: 0,
  };

  for (const { account, rate } of taxes) {
    const kind = getGstKind(account);
    const amount = (taxable * rate) / 100;
    if (kind === 'other') {
      continue;
    }

    line[kind] += amount;
    if (kind !== 'cess') {
      line.gstRate = round2(line.gstRate + rate);
    }
  }

  line.totalTax = line.cgst + line.sgst + line.igst + line.cess;
  return line;
}

/** Groups lines by HSN code and GST rate, in first-seen order. */
export function getHsnSummary(lines: GstLine[]): HsnSummaryRow[] {
  const rows = new Map<string, HsnSummaryRow>();
  for (const line of lines) {
    const key = `${line.hsnCode}|${line.gstRate}`;
    const row = rows.get(key);
    if (!row) {
      rows.set(key, { ...line });
      continue;
    }

    row.taxable += line.taxable;
    row.cgst += line.cgst;
    row.sgst += line.sgst;
    row.igst += line.igst;
    row.cess += line.cess;
    row.totalTax += line.totalTax;
  }

  return [...rows.values()];
}

export function getHsnSummaryTotal(rows: HsnSummaryRow[]): HsnSummaryRow {
  const total: HsnSummaryRow = {
    hsnCode: '',
    taxable: 0,
    gstRate: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    cess: 0,
    totalTax: 0,
  };

  for (const row of rows) {
    total.taxable += row.taxable;
    total.cgst += row.cgst;
    total.sgst += row.sgst;
    total.igst += row.igst;
    total.cess += row.cess;
    total.totalTax += row.totalTax;
  }

  return total;
}

export const defaultCopyLabels = [
  'Original for Recipient',
  'Duplicate for Transporter',
  'Triplicate for Supplier',
];

/**
 * Labels for each printed copy. One copy prints with no label, as before;
 * two or three use the user's labels (one per line), falling back to the
 * GST rule wording.
 */
export function getCopyLabels(
  count: number | string | undefined,
  labelsText?: string
): string[] {
  const copies = Math.min(Math.max(Math.trunc(Number(count) || 1), 1), 5);
  if (copies === 1) {
    return [''];
  }

  const custom = (labelsText ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const labels: string[] = [];
  for (let i = 0; i < copies; i++) {
    labels.push(custom[i] ?? defaultCopyLabels[i] ?? `Copy ${i + 1}`);
  }

  return labels;
}

const UPI_ID = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-]{1,64}$/;

export function isValidUpiId(upiId: string): boolean {
  return UPI_ID.test(upiId.trim());
}

/**
 * UPI deep link (NPCI "upi://pay" format) that any UPI app can scan.
 * Returns '' when the UPI ID is missing or malformed so no wrong QR prints.
 */
export function getUpiUri({
  upiId,
  payeeName,
  amount,
  note,
}: {
  upiId?: string;
  payeeName?: string;
  amount?: number;
  note?: string;
}): string {
  if (!upiId || !isValidUpiId(upiId)) {
    return '';
  }

  const params: [string, string][] = [['pa', upiId.trim()]];
  if (payeeName) {
    params.push(['pn', payeeName.trim().slice(0, 50)]);
  }

  if (amount && amount > 0) {
    params.push(['am', amount.toFixed(2)]);
  }

  params.push(['cu', 'INR']);
  if (note) {
    params.push(['tn', note.trim().slice(0, 50)]);
  }

  const query = params
    .map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%40/g, '@')}`)
    .join('&');
  return `upi://pay?${query}`;
}
