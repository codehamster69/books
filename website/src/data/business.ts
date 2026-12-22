/**
 * The seller behind Ledra, as shown on the contact and policy pages and in
 * the payment window. Set these as environment variables in Vercel
 * (Project Settings > Environment Variables) and redeploy; the licence
 * server prints the same values on receipts and invoices.
 *
 * Until a value is set, the site shows a bracketed reminder in its place.
 */
const env = (name: string) =>
  ((import.meta.env[name] as string | undefined) ?? '').trim();
const get = (name: string, reminder: string) => env(name) || `[${reminder}]`;

const gstin = env('BUSINESS_GSTIN');

export const BUSINESS = {
  brand: 'Ledra',
  /** Exactly as on the PAN (an individual's full name for now). */
  legalName: get('BUSINESS_LEGAL_NAME', 'Full legal name as on PAN'),
  address: get(
    'BUSINESS_ADDRESS',
    'Ward No 13, Indra Colony, Banwas, Singhana, PO Singhana, Dist Jhunjhunun, Rajasthan 333516'
  ).replace(/^\[(.*)\]$/, '$1'),
  phone: get('BUSINESS_PHONE', 'Contact phone number'),
  email: get('BUSINESS_EMAIL', 'Support email'),
  gstin,
  /** No GSTIN: no GST is charged and buyers get a plain receipt. */
  gstRegistered: gstin !== '',
  hours: 'Monday to Saturday, 10 am to 6 pm IST, except public holidays',
  /** Policy pages: date of the last change. */
  policyDate: '22 December 2026',
};

/** Price shown on the site; the server's PLANS must match (in paise). */
const BASE = 3999;
const GST_RATE = 18;
export const PRICE = {
  base: BASE,
  gstRate: BUSINESS.gstRegistered ? GST_RATE : 0,
  total: BUSINESS.gstRegistered
    ? Math.round(BASE * (100 + GST_RATE)) / 100
    : BASE,
};

export const inr = (n: number) =>
  `₹${n.toLocaleString('en-IN', {
    minimumFractionDigits: n % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;

/** "₹3,999" or "₹3,999 + 18% GST (...)", for prices in running text. */
export const priceText = BUSINESS.gstRegistered
  ? `${inr(PRICE.base)} + ${GST_RATE}% GST (${inr(PRICE.total)} in total)`
  : inr(PRICE.base);
