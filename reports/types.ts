import { DateTime } from 'luxon';
import { AccountRootType } from 'models/baseModels/Account/types';
import { BaseField, FieldType, RawValue } from 'schemas/types';
import type { QueryFilter } from 'utils/db/types';

export type ExportExtention = 'xlsx' | 'csv' | 'json';

export interface ReportCell {
  bold?: boolean;
  italics?: boolean;
  align?: 'left' | 'right' | 'center';
  width?: number;
  value: string;
  rawValue: RawValue | undefined | Date;
  indent?: number;
  color?: 'red' | 'green';
}

export interface ReportRow {
  cells: ReportCell[];
  document?: { schemaName: string; name: string };
  /** Another report this row opens, e.g. an account's General Ledger. */
  drillDown?: ReportDrillDown;
  level?: number;
  isGroup?: boolean;
  isEmpty?: boolean;
  folded?: boolean;
  foldedBelow?: boolean;
}
export type ReportData = ReportRow[];
export interface ReportDrillDown {
  reportName: string;
  filters: Record<string, string | boolean | null>;
}
export interface ColumnField extends Omit<BaseField, 'fieldtype'> {
  fieldtype: FieldType;
  align?: 'left' | 'right' | 'center';
  width?: number;
}

export type BalanceType = 'Credit' | 'Debit';
export type Periodicity = 'Monthly' | 'Quarterly' | 'Half Yearly' | 'Yearly';
export interface FinancialStatementOptions {
  rootType: AccountRootType;
  fromDate: string;
  toDate: string;
  balanceMustBe?: BalanceType;
  periodicity?: Periodicity;
  accumulateValues?: boolean;
}

export interface RawLedgerEntry {
  name: string;
  account: string;
  date: string;
  debit: string;
  credit: string;
  referenceType: string;
  referenceName: string;
  party: string;
  reverted: number;
  reverts: string;
  [key: string]: RawValue;
}

export type LedgerGroupBy = 'none' | 'account' | 'party' | 'referenceName';

export interface LedgerPageOptions {
  filters: QueryFilter;
  ascending: boolean;
  groupBy: LedgerGroupBy;
  page: number;
  pageSize: number;
  outputSummary?: boolean;
}

export interface LedgerSum {
  debitWhole: number;
  debitFrac: number;
  creditWhole: number;
  creditFrac: number;
  groupKey?: string | null;
}

export interface LedgerPage {
  page: number;
  count: number;
  rows: RawLedgerEntry[];
  closing: LedgerSum;
  openings: LedgerSum[];
  groupTotals: LedgerSum[];
}

export interface LedgerEntry {
  index?: string;
  name: number;
  account: string;
  date: Date | null;
  debit: number | null;
  credit: number | null;
  balance: number | null;
  /** Exact amounts in units, see utils/exactMoney.ts */
  debitUnits?: bigint;
  creditUnits?: bigint;
  referenceType: string;
  referenceName: string;
  party: string;
  reverted: boolean;
  reverts: string;
}

export type DateRange = { fromDate: DateTime; toDate: DateTime };
/**
 * Amounts are exact bigint units (value * 10^scale), see utils/exactMoney.ts.
 * They become numbers only when a report cell is built.
 */
export type ValueMap = Map<DateRange, Record<string, bigint>>;

export interface Account {
  name: string;
  rootType: AccountRootType;
  isGroup: boolean;
  parentAccount: string | null;
}

export type AccountTree = Record<string, AccountTreeNode>;
export interface AccountTreeNode extends Account {
  children?: AccountTreeNode[];
  valueMap?: ValueMap;
  prune?: boolean;
}

export type AccountList = AccountListNode[];
export interface AccountListNode extends Account {
  valueMap?: ValueMap;
  level?: number;
}

export type AccountNameValueMapMap = Map<string, ValueMap>;
export type BasedOn = 'Fiscal Year' | 'Until Date';

export interface TreeNode {
  name: string;
  children?: TreeNode[];
}

export type Tree = Record<string, TreeNode>;

export type RootTypeRow = {
  rootType: AccountRootType;
  rootNodes: AccountTreeNode[];
  rows: ReportData;
};
