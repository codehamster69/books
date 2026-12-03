/**
 * Combines what the QR code and the bill text say into one set of fields
 * for the confirm screen. The signed QR wins wherever both have a value,
 * because it is exact; text fills what the QR does not carry.
 */
import type { EInvoiceQrData } from './einvoiceQr';
import type { ExtractedBill } from './extractFields';
import type { InvoiceDraftInput } from '../draft/createDraft';

export const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 12, 18, 28, 40];

export interface ScannedBill {
  source: 'qr' | 'text' | 'qr+text';
  sellerGstin: string;
  sellerName: string;
  invoiceNo: string;
  date: string;
  docType: string;
  total: number | null;
  taxableValue: number | null;
  taxRate: number | null;
  interState: boolean | null;
  hsnCode: string;
  irn: string;
  warnings: string[];
}

function nearestSlab(rate: number): number | null {
  let best: number | null = null;
  for (const slab of GST_SLABS) {
    if (best === null || Math.abs(slab - rate) < Math.abs(best - rate)) {
      best = slab;
    }
  }
  return best !== null && Math.abs(best - rate) <= 0.3 ? best : null;
}

function guessTaxRate(text: ExtractedBill): number | null {
  const tax = (text.cgst ?? 0) + (text.sgst ?? 0) + (text.igst ?? 0);
  if (text.taxableValue && tax) {
    return nearestSlab((tax / text.taxableValue) * 100);
  }
  const printed = text.taxRates.filter((r) => GST_SLABS.includes(r));
  if (printed.length === 1) {
    // A lone 9% next to CGST and SGST means 18% in total.
    const split = text.cgst !== null || text.sgst !== null;
    return split && GST_SLABS.includes(printed[0] * 2)
      ? printed[0] * 2
      : printed[0];
  }
  return null;
}

export function mergeBillSources(
  qr: EInvoiceQrData | null,
  text: ExtractedBill | null
): ScannedBill {
  const warnings: string[] = [];
  const source = qr && text ? 'qr+text' : qr ? 'qr' : 'text';
  const bill: ScannedBill = {
    source,
    sellerGstin: qr?.sellerGstin || text?.sellerGstin || '',
    sellerName: text?.sellerName ?? '',
    invoiceNo: qr?.docNo || text?.invoiceNo || '',
    date: qr?.docDate || text?.date || '',
    docType: qr?.docType ?? 'INV',
    total: qr?.totalValue ?? text?.total ?? null,
    taxableValue: text?.taxableValue ?? null,
    taxRate: text ? guessTaxRate(text) : null,
    interState: null,
    hsnCode: qr?.mainHsnCode || text?.hsnCodes[0] || '',
    irn: qr?.irn ?? '',
    warnings,
  };

  if (text?.igst) {
    bill.interState = true;
  } else if (text?.cgst || text?.sgst) {
    bill.interState = false;
  }

  if (qr && text) {
    if (text.invoiceNo && text.invoiceNo !== qr.docNo) {
      warnings.push(
        `The printed invoice number (${text.invoiceNo}) differs from the QR code (${qr.docNo}). The QR code was used.`
      );
    }
    if (text.total !== null && Math.abs(text.total - qr.totalValue) > 1) {
      warnings.push(
        `The printed total (${text.total}) differs from the QR code (${qr.totalValue}). The QR code was used.`
      );
    }
  }
  if (text && !qr) {
    warnings.push(...text.warnings);
  }
  if (qr && qr.docType === 'CRN') {
    warnings.push(
      'This is a credit note from the supplier. Record it as a purchase return (debit note).'
    );
  } else if (qr && qr.docType === 'DBN') {
    warnings.push('This is a debit note from the supplier, not an invoice.');
  }
  if (bill.taxRate === null) {
    warnings.push('The GST rate could not be read. Choose it before saving.');
  }
  return bill;
}

/**
 * The confirm screen's values as a draft purchase invoice: one line for
 * the chosen item, priced so that the draft's total matches the bill.
 */
export function billToInvoiceInput(
  bill: ScannedBill,
  choice: { party: string; item: string; taxRate: number }
): InvoiceDraftInput {
  let taxable = bill.taxableValue;
  if (taxable === null && bill.total !== null) {
    taxable = Math.round((bill.total / (1 + choice.taxRate / 100)) * 100) / 100;
  }
  const note = bill.irn ? `IRN: ${bill.irn}` : undefined;
  return {
    schemaName: 'PurchaseInvoice',
    party: choice.party,
    date: bill.date,
    lines: [
      {
        item: choice.item,
        qty: 1,
        rate: taxable ?? 0,
        taxRate: choice.taxRate,
      },
    ],
    interState: bill.interState,
    billNo: bill.invoiceNo || undefined,
    billDate: bill.date || undefined,
    note,
  };
}
