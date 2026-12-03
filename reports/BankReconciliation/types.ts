export interface BankBookOptions {
  account: string;
  /** `YYYY-MM-DD`, inclusive */
  fromDate?: string;
  /** `YYYY-MM-DD`, inclusive */
  toDate: string;
}

export interface BankBookEntry {
  referenceType: string;
  referenceName: string;
  /** `YYYY-MM-DD` posting date */
  date: string;
  party: string;
  /** Cheque, UTR or other reference entered on the voucher */
  reference: string;
  /** Exact signed decimal: money into the bank is positive */
  amount: string;
  /** Bank date of the statement line this voucher was matched to */
  clearedOn?: string;
}
