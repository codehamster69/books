import type { ModelNameEnum } from 'models/types';

export type OutstandingInvoiceType =
  | ModelNameEnum.SalesInvoice
  | ModelNameEnum.PurchaseInvoice;

export interface OutstandingOptions {
  invoiceType: OutstandingInvoiceType;
  asOfDate: string;
  party?: string;
  moneyScale?: number;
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
