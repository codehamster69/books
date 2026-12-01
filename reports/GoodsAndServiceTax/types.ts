export enum TransferTypeEnum {
  'B2B' = 'B2B',
  'B2CL' = 'B2CL',
  'B2CS' = 'B2CS',
  'NR' = 'NR',
}

export type TransferType = keyof typeof TransferTypeEnum;
export type GSTRType = 'GSTR-1' | 'GSTR-2';
export interface GSTRRow {
  gstin: string;
  partyName: string;
  invNo: string;
  invDate: Date;
  rate: number;
  reverseCharge: 'Y' | 'N';
  inState: boolean;
  place: string;
  invAmt: number;
  taxVal: number;
  igstAmt?: number;
  cgstAmt?: number;
  sgstAmt?: number;
  exempt?: boolean;
  nonGST?: boolean;
  nilRated?: boolean;
}

// Serializable data read in one SQLite snapshot for the report and its exports.
export interface GstInvoice {
  name: string;
  date: string;
  party: string;
  gstin: string | null;
  placeOfSupply?: string;
  pos?: string;
  addressPos: string | null;
  addressState: string | null;
  grandTotal: string;
  netTotal: string;
  returnAgainst: string | null;
  discountAfterTax: number;
  setDiscountAmount: number;
  discountAmount: string;
  discountPercent: number;
  taxes: GstPostedTax[];
  items: GstItem[];
}

export interface GstPostedTax {
  parent: string;
  account: string;
  rate: number;
  amount: string;
}

export interface GstItem {
  parent: string;
  amount: string;
  rate: string;
  quantity: number;
  setItemDiscountAmount: number;
  itemDiscountAmount: string;
  itemDiscountPercent: number;
  CGST: number | null;
  SGST: number | null;
  IGST: number | null;
}
