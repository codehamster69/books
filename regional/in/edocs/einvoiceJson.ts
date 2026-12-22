/**
 * E-invoice JSON in the IRP schema (version 1.1), as accepted by the e-invoice
 * portal's bulk upload and offline tools: a JSON array with one object per
 * document. The portal returns the IRN and signed QR for each document.
 *
 * Amounts are rounded to 2 decimals per line; the difference between the
 * rounded totals and the invoice total goes to RndOffAmt, which the schema
 * allows for exactly this purpose.
 */
import { DateTime } from 'luxon';
import type { Money } from 'pesa';
import type { EDocParty, EDocument } from './eDocuments';

export const EINVOICE_SCHEMA_VERSION = '1.1';

// Sums are kept in whole paise so they never drift.
const paise = (money: Money) => Math.round(Number(money.abs().round(2)) * 100);
const rupees = (value: number) => value / 100;
const portalDate = (iso: string) =>
  DateTime.fromISO(iso).toFormat('dd/MM/yyyy');
const optional = (text: string) => (text ? text : undefined);

function partyDetails(party: EDocParty, locMax = 100) {
  return {
    Gstin: party.gstin || 'URP',
    LglNm: party.legalName.slice(0, 100),
    Addr1: party.address1.slice(0, 100),
    Addr2: optional(party.address2.slice(0, 100)),
    Loc: party.city.slice(0, locMax),
    Pin: Number(party.pin),
    Stcd: party.stateCode,
    Ph: party.phone.length >= 6 ? party.phone.slice(0, 12) : undefined,
    Em: optional(party.email.slice(0, 100)),
  };
}

export function buildEinvoice(doc: EDocument) {
  const isReverseCharge =
    doc.supplyType === 'RCMDOM' || doc.supplyType === 'RCMIMP';
  let assessable = 0;
  let igst = 0;
  let cgst = 0;
  let sgst = 0;
  let itemsTotal = 0;
  const ItemList = doc.lines.map((line, index) => {
    const qty = Math.abs(line.quantity);
    const assAmt = paise(line.taxable);
    const gross = qty ? Math.round(line.unitPrice.float * qty * 100) : assAmt;
    // Item and invoice discounts before tax, as one figure per line.
    const discount = Math.max(gross - assAmt, 0);
    const lineIgst = paise(line.igst);
    const lineCgst = paise(line.cgst);
    const lineSgst = paise(line.sgst);
    const totItemVal = assAmt + lineIgst + lineCgst + lineSgst;
    assessable += assAmt;
    igst += lineIgst;
    cgst += lineCgst;
    sgst += lineSgst;
    itemsTotal += totItemVal;
    return {
      SlNo: String(index + 1),
      PrdDesc: line.itemName.slice(0, 300),
      IsServc: line.isService ? 'Y' : 'N',
      HsnCd: line.hsn,
      Qty: line.isService ? undefined : Number(qty.toFixed(3)),
      Unit: line.isService ? undefined : line.uqc,
      UnitPrice: Number(line.unitPrice.float.toFixed(3)),
      TotAmt: rupees(assAmt + discount),
      Discount: rupees(discount),
      AssAmt: rupees(assAmt),
      GstRt: line.kind === 'taxable' ? line.rate : 0,
      IgstAmt: rupees(lineIgst),
      CgstAmt: rupees(lineCgst),
      SgstAmt: rupees(lineSgst),
      CesAmt: 0,
      TotItemVal: rupees(totItemVal),
      OrgCntry: doc.supplyType === 'RCMIMP' ? doc.seller.country : undefined,
    };
  });

  const discount = paise(doc.discountAfterTax);
  const total = paise(doc.total);
  // TCS collected on the bill goes in OthChrg, not in the round-off.
  const otherCharges = doc.otherCharges ? paise(doc.otherCharges) : 0;

  return {
    Version: EINVOICE_SCHEMA_VERSION,
    TranDtls: {
      TaxSch: 'GST',
      SupTyp: doc.supplyType,
      RegRev: isReverseCharge ? 'Y' : 'N',
      IgstOnIntra: 'N',
    },
    DocDtls: {
      Typ: doc.docType,
      No: doc.name,
      Dt: portalDate(doc.date),
    },
    // INV-01 v1.1: the seller's Loc is at most 50 characters, the buyer's 100.
    SellerDtls: partyDetails(doc.seller, 50),
    BuyerDtls: { ...partyDetails(doc.buyer), Pos: doc.placeOfSupply },
    ItemList,
    ValDtls: {
      AssVal: rupees(assessable),
      CgstVal: rupees(cgst),
      SgstVal: rupees(sgst),
      IgstVal: rupees(igst),
      CesVal: 0,
      Discount: rupees(discount),
      OthChrg: rupees(otherCharges),
      // Whatever the rounded lines do not explain, so that
      // TotInvVal = AssVal + taxes - Discount + OthChrg + RndOffAmt.
      RndOffAmt: rupees(total - itemsTotal + discount - otherCharges),
      TotInvVal: rupees(total),
    },
    ...(doc.export
      ? {
          ExpDtls: {
            ShipBNo: optional(doc.export.shippingBillNo),
            ShipBDt: doc.export.shippingBillDate
              ? portalDate(doc.export.shippingBillDate)
              : undefined,
            Port: optional(doc.export.port),
            ForCur: optional(doc.export.currency),
            CntCode: optional(doc.export.country),
          },
        }
      : {}),
    ...(doc.original
      ? {
          RefDtls: {
            PrecDocDtls: [
              {
                InvNo: doc.original.name,
                InvDt: portalDate(doc.original.date),
              },
            ],
          },
        }
      : {}),
  };
}

/** One upload file for many documents. Undefined fields are dropped. */
export function buildEinvoiceFile(docs: EDocument[]) {
  return JSON.stringify(docs.map(buildEinvoice), null, 2);
}
