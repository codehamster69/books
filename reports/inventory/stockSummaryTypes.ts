export interface StockSummaryOptions {
  fromDate?: string;
  toDateExclusive?: string;
  item?: string;
  location?: string;
  groupByLocation?: boolean;
  moneyScale?: number;
}

export interface StockSummaryRow {
  item: string;
  location: string | null;
  openingQuantity: number;
  openingValue: string;
  inwardQuantity: number;
  inwardValue: string;
  outwardQuantity: number;
  outwardValue: string;
  closingQuantity: number;
  closingValue: string;
}
