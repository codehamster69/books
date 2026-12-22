/**
 * Pulls the fields a purchase entry needs out of OCR text from a bill.
 * Every rule here is plain pattern matching, so results are predictable
 * and the user can see why a value was picked.
 */
import { findGstins } from '../common/gstin';
import { amountsInLine } from '../common/numbers';

export interface ExtractedBill {
  gstins: string[];
  /** The GSTIN that is not the user's own company, if any. */
  sellerGstin: string;
  buyerGstin: string;
  invoiceNo: string;
  /** ISO yyyy-mm-dd */
  date: string;
  sellerName: string;
  taxableValue: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  cess: number | null;
  total: number | null;
  /** GST rates printed on the bill, e.g. [18] */
  taxRates: number[];
  hsnCodes: string[];
  warnings: string[];
}

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function pad(value: string) {
  return value.padStart(2, '0');
}

function fullYear(year: string) {
  return year.length === 2 ? `20${year}` : year;
}

function validIso(y: string, m: string, d: string): string {
  const iso = `${fullYear(y)}-${pad(m)}-${pad(d)}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === iso
    ? iso
    : '';
}

/** Finds dates as Indian bills print them: day first. */
export function findDates(text: string): string[] {
  const dates: string[] = [];
  const numeric = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/g;
  const named =
    /\b(\d{1,2})(?:st|nd|rd|th)?[\s./-]*([A-Za-z]{3,9})[\s.,/-]*(\d{4}|\d{2})\b/g;
  const monthFirst =
    /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  const found: [number, string][] = [];
  for (const m of text.matchAll(numeric)) {
    const value = validIso(m[3], m[2], m[1]);
    if (value) {
      found.push([m.index ?? 0, value]);
    }
  }
  for (const m of text.matchAll(named)) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    const value = month ? validIso(m[3], month, m[1]) : '';
    if (value) {
      found.push([m.index ?? 0, value]);
    }
  }
  for (const m of text.matchAll(monthFirst)) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    const value = month ? validIso(m[3], month, m[2]) : '';
    if (value) {
      found.push([m.index ?? 0, value]);
    }
  }
  for (const m of text.matchAll(iso)) {
    const value = validIso(m[1], m[2], m[3]);
    if (value) {
      found.push([m.index ?? 0, value]);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  for (const [, value] of found) {
    if (!dates.includes(value)) {
      dates.push(value);
    }
  }
  return dates;
}

const INVOICE_LABEL =
  /\b(?:tax\s+)?(?:invoice|inv|bill|voucher)\s*(?:no|number|num|#)\.?\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9/\-_.]{0,24})/i;
/** Ledra's own bills print a bare "Number" beside the invoice number. */
const PLAIN_NUMBER_LABEL =
  /^(?:bill\s+to\s+)?number\s*:?\s*([A-Z0-9][A-Z0-9/\-_.]{0,24})/i;
const DATE_LABEL = /\b(?:invoice\s+|bill\s+|inv\.?\s+)?dated?\b/i;

function lastAmount(line: string): number | null {
  const amounts = amountsInLine(line);
  return amounts.length ? amounts[amounts.length - 1] : null;
}

function findLabelled(lines: string[], label: RegExp): number | null {
  // Prefer the last matching line: summaries sit at the bottom of a bill.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (label.test(lines[i])) {
      const amount = lastAmount(lines[i]);
      if (amount !== null) {
        return amount;
      }
      // A bare label may have its figure on the next line. Table headers
      // ("Taxable | CGST | SGST") are longer and are skipped.
      const bare = lines[i].split(/\s+/).length <= 3;
      const next = bare && lines[i + 1] ? lastAmount(lines[i + 1]) : null;
      if (next !== null) {
        return next;
      }
    }
  }
  return null;
}

const NOT_A_NAME =
  /(tax\s+invoice|invoice|original|duplicate|triplicate|recipient|transporter|supplier|bill\s+of\s+supply|gstin|cash\s+memo|estimate|page\s+\d)/i;

/**
 * Drops OCR noise that shares the line with the name, such as specks
 * from a logo or QR code: "SHARMA CEMENT AGENCIES ‘dBi iin ay".
 */
function cleanName(line: string): string {
  const words = line.split(/\s+/);
  const isCaps = (w: string) =>
    /^[A-Z0-9&.,()'/-]+$/.test(w) && /[A-Z]/.test(w);
  const caps = [];
  for (const word of words) {
    if (!isCaps(word)) {
      break;
    }
    caps.push(word);
  }
  // Names printed in capitals: keep only the capitalised run.
  if (caps.length >= 2) {
    return caps.join(' ');
  }
  const kept = [];
  for (const word of words) {
    if (!/^[A-Za-z0-9&.,()'/-]+$/.test(word)) {
      break;
    }
    kept.push(word);
  }
  return kept.join(' ');
}

function guessSellerName(lines: string[], sellerGstin: string): string {
  // The seller's name usually heads the bill, above the first GSTIN line.
  const gstinLine = sellerGstin
    ? lines.findIndex((l) =>
        l
          .toUpperCase()
          .replace(/[^0-9A-Z]/g, '')
          .includes(sellerGstin)
      )
    : -1;
  const limit = gstinLine > 0 ? gstinLine : Math.min(lines.length, 6);
  for (let i = 0; i < limit; i++) {
    const line = lines[i].trim();
    const letters = line.replace(/[^A-Za-z]/g, '').length;
    if (letters >= 4 && letters / line.length > 0.6 && !NOT_A_NAME.test(line)) {
      return cleanName(line);
    }
  }
  return '';
}

export function extractBillFields(text: string, ownGstin = ''): ExtractedBill {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const warnings: string[] = [];
  const own = ownGstin.toUpperCase();

  const gstins = findGstins(text);
  const others = gstins.filter((g) => g !== own);
  const sellerGstin = others[0] ?? '';
  let buyerGstin = own && gstins.includes(own) ? own : others[1] ?? '';
  if (own && !gstins.includes(own) && gstins.length) {
    warnings.push('Your company GSTIN is not printed on this bill.');
  }
  if (!own && others.length > 1) {
    buyerGstin = others[1];
  }

  let invoiceNo = '';
  for (const line of lines) {
    const match = INVOICE_LABEL.exec(line) ?? PLAIN_NUMBER_LABEL.exec(line);
    // Skip words that follow the label but are not numbers ("Invoice Date").
    if (match && /\d/.test(match[1])) {
      invoiceNo = match[1].replace(/[.\-]+$/, '');
      break;
    }
  }

  let date = '';
  for (const line of lines) {
    if (DATE_LABEL.test(line)) {
      date = findDates(line)[0] ?? '';
      if (date) {
        break;
      }
    }
  }
  date ||= findDates(text)[0] ?? '';

  const taxableValue = findLabelled(
    lines,
    /(taxable\s*(value|amount|amt)|sub\s*-?\s*total|total\s+before\s+tax)/i
  );
  const cgst = findLabelled(lines, /\bc\s*gst\b/i);
  const sgst = findLabelled(lines, /\b(s|ut)\s*gst\b/i);
  const igst = findLabelled(lines, /\bi\s*gst\b/i);
  const cess = findLabelled(lines, /\bcess\b/i);
  const total = findLabelled(
    lines,
    /(grand\s*total|invoice\s*(total|value|amount)|total\s*(invoice\s*)?(amount|value)|net\s*(amount|payable|total)|amount\s*payable|total\s*rs)/i
  );

  const taxRates: number[] = [];
  for (const m of text.matchAll(/(\d{1,2}(?:\.\d{1,2})?)\s*%/g)) {
    const rate = Number(m[1]);
    // CGST/SGST print half rates; record what is printed and let the
    // draft step decide.
    if (rate > 0 && rate <= 40 && !taxRates.includes(rate)) {
      taxRates.push(rate);
    }
  }

  const hsnCodes: string[] = [];
  for (const m of text.matchAll(
    /\b(?:hsn|sac)(?:\s*code)?\s*[:\-]?\s*(\d{4,8})\b/gi
  )) {
    if (!hsnCodes.includes(m[1])) {
      hsnCodes.push(m[1]);
    }
  }

  if (taxableValue !== null && total !== null) {
    const tax = (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0) + (cess ?? 0);
    const diff = Math.abs(taxableValue + tax - total);
    // Bills round the total to the rupee.
    if (diff > 1) {
      warnings.push(
        `Taxable value plus tax (${(taxableValue + tax).toFixed(
          2
        )}) does not match the total (${total.toFixed(2)}). Check the figures.`
      );
    }
  }
  if (!sellerGstin) {
    warnings.push('No valid supplier GSTIN was found.');
  }
  if (!invoiceNo) {
    warnings.push('No invoice number was found.');
  }
  if (!date) {
    warnings.push('No invoice date was found.');
  }

  return {
    gstins,
    sellerGstin,
    buyerGstin,
    invoiceNo,
    date,
    sellerName: guessSellerName(lines, sellerGstin),
    taxableValue,
    cgst,
    sgst,
    igst,
    cess,
    total,
    taxRates,
    hsnCodes,
    warnings,
  };
}
