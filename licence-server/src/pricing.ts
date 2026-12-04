/**
 * Prices, GST and licence terms. Pure functions, so tests cover them fully.
 * Money is always integer paise.
 */
import { addDays } from '../../utils/licence/index.js';
import type { Env } from './env.js';

export interface Plan {
  /** Short stable id, e.g. "year". */
  id: string;
  /** Shown on keys and invoices, e.g. "Ledra (1 year)". */
  name: string;
  /** Price per licence in paise, before GST. */
  price: number;
  /** Length in months; 0 means the key never expires. */
  months: number;
}

export interface Seller {
  name: string;
  gstin: string;
  /** Two-digit GST state code of the seller's registration. */
  state_code: string;
  address: string;
  email: string;
}

export function plans(env: Env): Plan[] {
  const list = JSON.parse(env.PLANS) as Plan[];
  for (const p of list) {
    if (
      !p.id ||
      !p.name ||
      !Number.isInteger(p.price) ||
      p.price <= 0 ||
      !Number.isInteger(p.months) ||
      p.months < 0
    ) {
      throw new Error(`Bad plan in PLANS: ${JSON.stringify(p)}`);
    }
  }
  return list;
}

export function findPlan(env: Env, id: string): Plan | undefined {
  return plans(env).find((p) => p.id === id);
}

export function seller(env: Env): Seller {
  const s = JSON.parse(env.SELLER || '{}') as Partial<Seller>;
  return {
    name: s.name ?? '',
    gstin: (s.gstin ?? '').toUpperCase(),
    state_code: s.state_code ?? '',
    address: s.address ?? '',
    email: s.email ?? '',
  };
}

/**
 * GST charged on new orders: none while the seller has no GSTIN (an
 * unregistered seller must not collect GST), else GST_RATE.
 */
export function gstRate(env: Env): number {
  if (!seller(env).gstin) {
    return 0;
  }
  const rate = Number(env.GST_RATE);
  if (!Number.isFinite(rate) || rate < 0 || rate > 40) {
    throw new Error('GST_RATE must be a percentage.');
  }
  return rate;
}

export interface Quote {
  unit_price: number;
  quantity: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

/**
 * Price for `quantity` licences. Within the seller's state GST is split into
 * CGST and SGST; to any other state it is IGST.
 */
export function quote(
  plan: Plan,
  quantity: number,
  discountPct: number,
  rate: number,
  sellerState: string,
  buyerState: string
): Quote {
  const unit_price = Math.round((plan.price * (100 - discountPct)) / 100);
  const taxable = unit_price * quantity;
  const gst = Math.round((taxable * rate) / 100);
  const intra = sellerState === buyerState;
  const cgst = intra ? Math.floor(gst / 2) : 0;
  const sgst = intra ? gst - cgst : 0;
  const igst = intra ? 0 : gst;
  return {
    unit_price,
    quantity,
    taxable,
    cgst,
    sgst,
    igst,
    total: taxable + gst,
  };
}

/** Commission on an order: a share of its pre-GST value. */
export function commission(taxable: number, pct: number): number {
  return Math.round((taxable * pct) / 100);
}

const IST_MS = 5.5 * 3_600_000;

/** The calendar date in India at a moment, as YYYY-MM-DD. */
export function indiaDate(ms: number): string {
  return new Date(ms + IST_MS).toISOString().slice(0, 10);
}

/** Financial year label for a date, e.g. "26-27" for 2026-12-04. */
export function financialYear(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const start = month >= 4 ? year : year - 1;
  const two = (y: number) => String(y % 100).padStart(2, '0');
  return `${two(start)}-${two(start + 1)}`;
}

/**
 * Invoice numbers restart each financial year: LED/26-27/00001. GST allows
 * at most 16 characters of letters, digits, "-" and "/".
 */
export function invoiceNumber(prefix: string, fy: string, seq: number): string {
  const no = `${prefix}/${fy}/${String(seq).padStart(5, '0')}`;
  if (!/^[A-Za-z0-9/-]{1,16}$/.test(no)) {
    throw new Error(`Invoice number ${no} breaks the GST format.`);
  }
  return no;
}

export function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)
  ).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/**
 * First and last day of a licence term. A renewal starts the day after the
 * old key ends if that is later than today, so renewing early loses nothing.
 */
export function term(
  today: string,
  months: number,
  renewsExpiry?: string | null
): { issued: string; expires: string | null } {
  let start = today;
  if (renewsExpiry && renewsExpiry >= today) {
    start = addDays(renewsExpiry, 1);
  }
  return {
    issued: today,
    expires: months ? addDays(addMonths(start, months), -1) : null,
  };
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

function below100(n: number): string {
  return n < 20
    ? ONES[n]
    : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
}

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? below100(r) : '']
    .filter(Boolean)
    .join(' ');
}

/** Indian-system words for an amount, e.g. "Rupees Seven Thousand ... Paise Only". */
export function amountInWords(paise: number): string {
  let rupees = Math.floor(paise / 100);
  const p = paise % 100;
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10_000_000);
  rupees %= 10_000_000;
  const lakh = Math.floor(rupees / 100_000);
  rupees %= 100_000;
  const thousand = Math.floor(rupees / 1000);
  rupees %= 1000;
  if (crore) parts.push(`${below1000(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rupees) parts.push(below1000(rupees));
  const words = `Rupees ${parts.join(' ') || 'Zero'}`;
  return `${words}${p ? ` and ${below100(p)} Paise` : ''} Only`;
}

/** 707882 -> "7,078.82" (Indian grouping). */
export function rupees(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const whole = String(Math.floor(abs / 100));
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  const grouped = rest ? `${rest},${last3}` : last3;
  return `${neg ? '-' : ''}${grouped}.${String(abs % 100).padStart(2, '0')}`;
}

export const STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};
