/**
 * E-way bill bulk upload JSON for the e-way bill portal (Generate →
 * Bulk). One file holds many bills under `billLists`. Only outward supplies
 * (tax invoices) are written; a sales return moves goods inward and needs a
 * different bill, which is left to the portal.
 *
 * Codes used, as defined by the portal: supplyType "O" outward,
 * subSupplyType "1" supply, docType "INV", transactionType 1 regular,
 * transMode 1 road / 2 rail / 3 air / 4 ship / 6 metro rail (5 is the portal's
 * own "in transit"), vehicleType "R" regular.
 *
 * Key names follow the portal's bulk JSON format (the layout its Excel
 * template and converter produce), not the e-way bill API, whose names
 * differ (for example transactionType, otherValue, actFromStateCode, which
 * the bulk file calls transType, OthValue, actualFromStateCode).
 */
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import type { EDocument } from './eDocuments';

export const EWAYBILL_JSON_VERSION = '1.0.0621';

export interface Transport {
  mode: 1 | 2 | 3 | 4 | 6;
  /** Approximate distance in km; 0 lets the portal work it out from PINs */
  distanceKm: number;
  vehicleNo?: string;
  transporterId?: string;
  transporterName?: string;
  /** Railway receipt, airway bill or bill of lading number */
  transportDocNo?: string;
  /** `YYYY-MM-DD` */
  transportDocDate?: string;
}

const paise = (money: Money) => Math.round(Number(money.abs().round(2)) * 100);
const rupees = (value: number) => value / 100;
const portalDate = (iso: string) =>
  DateTime.fromISO(iso).toFormat('dd/MM/yyyy');

/** Problems the portal would reject this bill for, beyond the document's own. */
export function transportProblems(transport: Transport) {
  const problems: string[] = [];
  if (!Number.isInteger(transport.distanceKm) || transport.distanceKm < 0) {
    problems.push(
      'Distance must be a whole number of km (0 to let the portal calculate it)'
    );
  }
  if (transport.mode === 1 && transport.vehicleNo) {
    const vehicle = transport.vehicleNo.replace(/[\s-]/g, '').toUpperCase();
    if (!/^[A-Z]{2}[0-9A-Z]{4,8}$/.test(vehicle)) {
      problems.push(`Vehicle number "${transport.vehicleNo}" is not valid`);
    }
  }
  if (transport.mode !== 1 && !transport.transportDocNo) {
    problems.push('Rail, air and ship need the transport document number');
  }
  if (!transport.vehicleNo && !transport.transporterId) {
    problems.push('Give a vehicle number or a transporter ID');
  }
  return problems;
}

/**
 * Bills this file can hold. Exports need a different bill (to the port, with
 * the buyer abroad), which is left to the portal; our own reverse charge
 * invoices move nothing.
 */
export function canMakeEwayBill(doc: EDocument) {
  return (
    doc.docType === 'INV' &&
    doc.schemaName === ModelNameEnum.SalesInvoice &&
    !doc.export
  );
}

export function buildEwayBill(doc: EDocument, transport: Transport) {
  let taxable = 0;
  let igst = 0;
  let cgst = 0;
  let sgst = 0;
  const itemList = doc.lines.map((line, index) => {
    taxable += paise(line.taxable);
    igst += paise(line.igst);
    cgst += paise(line.cgst);
    sgst += paise(line.sgst);
    const rate = line.kind === 'taxable' ? line.rate : 0;
    return {
      itemNo: index + 1,
      productName: line.itemName.slice(0, 100),
      productDesc: line.itemName.slice(0, 100),
      hsnCode: Number(line.hsn),
      quantity: Math.abs(line.quantity),
      qtyUnit: line.isService ? 'OTH' : line.uqc,
      taxableAmount: rupees(paise(line.taxable)),
      igstRate: doc.inState ? 0 : rate,
      cgstRate: doc.inState ? rate / 2 : 0,
      sgstRate: doc.inState ? rate / 2 : 0,
      cessRate: 0,
      cessNonAdvol: 0,
    };
  });

  const total = paise(doc.total);
  const vehicleNo = transport.vehicleNo?.replace(/[\s-]/g, '').toUpperCase();
  return {
    userGstin: doc.seller.gstin,
    supplyType: 'O',
    subSupplyType: 1,
    subSupplyDesc: '',
    docType: 'INV',
    docNo: doc.name,
    docDate: portalDate(doc.date),
    transType: 1,
    fromGstin: doc.seller.gstin,
    fromTrdName: doc.seller.legalName.slice(0, 100),
    fromAddr1: doc.seller.address1.slice(0, 120),
    fromAddr2: doc.seller.address2.slice(0, 120),
    fromPlace: doc.seller.city.slice(0, 50),
    fromPincode: Number(doc.seller.pin),
    fromStateCode: Number(doc.seller.stateCode),
    actualFromStateCode: Number(doc.seller.stateCode),
    toGstin: doc.buyer.gstin || 'URP',
    toTrdName: doc.buyer.legalName.slice(0, 100),
    toAddr1: doc.buyer.address1.slice(0, 120),
    toAddr2: doc.buyer.address2.slice(0, 120),
    toPlace: doc.buyer.city.slice(0, 50),
    toPincode: Number(doc.buyer.pin),
    toStateCode: Number(doc.placeOfSupply || doc.buyer.stateCode),
    actualToStateCode: Number(doc.buyer.stateCode),
    totalValue: rupees(taxable),
    cgstValue: rupees(cgst),
    sgstValue: rupees(sgst),
    igstValue: rupees(igst),
    cessValue: 0,
    TotNonAdvolVal: 0,
    // Round-off and discounts after tax, so that the parts add up.
    OthValue: rupees(total - taxable - igst - cgst - sgst),
    totInvValue: rupees(total),
    transMode: transport.mode,
    transDistance: transport.distanceKm,
    transporterName: transport.transporterName ?? '',
    transporterId: transport.transporterId ?? '',
    transDocNo: transport.transportDocNo ?? '',
    transDocDate: transport.transportDocDate
      ? portalDate(transport.transportDocDate)
      : '',
    vehicleNo: vehicleNo ?? '',
    vehicleType: 'R',
    mainHsnCode: itemList.length ? itemList[0].hsnCode : 0,
    itemList,
  };
}

export function buildEwayBillFile(docs: EDocument[], transport: Transport) {
  return JSON.stringify(
    {
      version: EWAYBILL_JSON_VERSION,
      billLists: docs
        .filter(canMakeEwayBill)
        .map((doc) => buildEwayBill(doc, transport)),
    },
    null,
    2
  );
}
