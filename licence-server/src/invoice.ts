/**
 * Printable document for a paid order: a GST tax invoice when the seller
 * had a GSTIN at the time of sale, otherwise a plain receipt (no GST).
 */
import type { Order } from './db.js';
import { escapeHtml as e } from './http.js';
import {
  amountInWords,
  gstRate,
  rupees,
  Seller,
  seller,
  STATES,
} from './pricing.js';
import type { Env } from './env.js';

/** SAC for licensing the right to use computer software. */
const SAC = '997331';

export function invoiceHtml(env: Env, o: Order): string {
  // What was true when the order was placed (older orders: current settings).
  const s: Seller = o.seller_json
    ? (JSON.parse(o.seller_json) as Seller)
    : seller(env);
  const rate = o.gst_rate ?? gstRate(env);
  const taxInvoice = Boolean(s.gstin) && o.cgst + o.sgst + o.igst > 0;
  const heading = taxInvoice ? 'Tax invoice' : 'Receipt';
  const intra = o.igst === 0 && o.cgst + o.sgst > 0;
  const date = new Date((o.paid_at ?? o.created_at) + 5.5 * 3_600_000)
    .toISOString()
    .slice(0, 10);
  const tax = !taxInvoice
    ? ''
    : intra
    ? `<tr><td colspan="4">CGST @ ${rate / 2}%</td><td class="r">${rupees(
        o.cgst
      )}</td></tr>
       <tr><td colspan="4">SGST @ ${rate / 2}%</td><td class="r">${rupees(
        o.sgst
      )}</td></tr>`
    : `<tr><td colspan="4">IGST @ ${rate}%</td><td class="r">${rupees(
        o.igst
      )}</td></tr>`;
  const what =
    o.kind === 'credits'
      ? `${o.plan_name}, partner licences`
      : o.kind === 'renewal'
      ? `${o.plan_name}, renewal`
      : o.plan_name;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading} ${e(o.invoice_no ?? '')}</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;color:#111;max-width:52rem;margin:1.5rem auto;padding:0 1rem}
h1{font-size:1.25rem;margin:0 0 1rem;text-align:center;letter-spacing:.05em}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:1rem;border:1px solid #999;padding:.75rem}
table{width:100%;border-collapse:collapse;margin-top:1rem}th,td{border:1px solid #999;padding:.4rem;text-align:left;vertical-align:top}
.r{text-align:right}.muted{color:#555;font-size:12px}
@media print{body{margin:0}}
</style></head><body>
<h1>${heading.toUpperCase()}</h1>
<div class="grid">
<div><b>${e(s.name)}</b><br>${e(s.address).replace(
    /\n/g,
    '<br>'
  )}<br>${
    s.gstin ? `GSTIN: ${e(s.gstin)}<br>` : ''
  }State: ${e(STATES[s.state_code] ?? '')} (${e(
    s.state_code
  )})<br>${e(s.email)}</div>
<div>${taxInvoice ? 'Invoice' : 'Receipt'} no: <b>${e(o.invoice_no ?? '')}</b><br>Date: ${e(
    date
  )}<br>Order: ${e(o.id)}<br>Payment ref: ${e(o.payment_ref)}</div>
<div><b>Bill to</b><br>${e(o.business_name)}<br>${e(o.address).replace(
    /\n/g,
    '<br>'
  )}${o.address ? '<br>' : ''}${o.gstin ? `GSTIN: ${e(o.gstin)}<br>` : ''}${e(
    o.email
  )}</div>
<div>${
    taxInvoice
      ? `Place of supply: ${e(STATES[o.state_code] ?? '')} (${e(
          o.state_code
        )})<br>Reverse charge: No`
      : `State: ${e(STATES[o.state_code] ?? '')}`
  }</div>
</div>
<table><thead><tr><th>Description</th><th>SAC</th><th class="r">Qty</th><th class="r">Rate (₹)</th><th class="r">Amount (₹)</th></tr></thead>
<tbody><tr><td>${e(what)}</td><td>${SAC}</td><td class="r">${
    o.quantity
  }</td><td class="r">${rupees(o.unit_price)}</td><td class="r">${rupees(
    o.taxable
  )}</td></tr>
${
  taxInvoice
    ? `<tr><td colspan="4">Taxable value</td><td class="r">${rupees(
        o.taxable
      )}</td></tr>`
    : ''
}
${tax}
<tr><th colspan="4">Total</th><th class="r">₹${rupees(
    o.total
  )}</th></tr></tbody></table>
<p>${e(amountInWords(o.total))}</p>
${
  taxInvoice
    ? ''
    : '<p class="muted">The seller is not registered under GST, so no GST is charged and this is not a tax invoice.</p>'
}
<p class="muted">Paid online. This is a computer-generated ${heading.toLowerCase()} and needs no signature.</p>
</body></html>`;
}
