import type { ModelNameEnum } from 'models/types';

export type OutstandingInvoiceType =
  | ModelNameEnum.SalesInvoice
  | ModelNameEnum.PurchaseInvoice;

export interface OutstandingOptions {
  invoiceType: OutstandingInvoiceType;
  asOfDate: string;
  party?: string;
  moneyScale?: number;
  /** One row per bill (its name in `party`), without on-account amounts. */
  byBill?: boolean;
}

export interface OutstandingAmounts {
  days0To30: string;
  days31To60: string;
  days61To90: string;
  days91Plus: string;
  onAccount: string;
  total: string;
}

export interface OutstandingPartyTotals extends OutstandingAmounts {
  party: string;
}
