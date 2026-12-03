import { BatchExpiry } from './BatchExpiry/BatchExpiry';
import { BalanceSheet } from './BalanceSheet/BalanceSheet';
import { BankReconciliation } from './BankReconciliation/BankReconciliation';
import {
  BudgetVsActual,
  CostCenterSummary,
} from './CostCenter/CostCenterReports';
import { DayBook } from './DayBook/DayBook';
import { GeneralLedger } from './GeneralLedger/GeneralLedger';
import { GSTR1 } from './GoodsAndServiceTax/GSTR1';
import { GSTR2 } from './GoodsAndServiceTax/GSTR2';
import { GSTR3B } from './GoodsAndServiceTax/GSTR3B';
import { GstCheck } from './GoodsAndServiceTax/GstCheck';
import {
  OutstandingPayables,
  OutstandingReceivables,
} from './Outstanding/Outstanding';
import {
  PendingPurchaseOrders,
  PendingSalesOrders,
} from './PendingOrders/PendingOrders';
import { ProfitAndLoss } from './ProfitAndLoss/ProfitAndLoss';
import { TdsDeductions } from './TdsDeductions/TdsDeductions';
import { TrialBalance } from './TrialBalance/TrialBalance';
import { StockBalance } from './inventory/StockBalance';
import { StockLedger } from './inventory/StockLedger';
import { StockSummary } from './inventory/StockSummary';

export const reports = {
  GeneralLedger,
  DayBook,
  ProfitAndLoss,
  BalanceSheet,
  TrialBalance,
  CostCenterSummary,
  BudgetVsActual,
  OutstandingReceivables,
  OutstandingPayables,
  BankReconciliation,
  GSTR1,
  GSTR2,
  GSTR3B,
  GstCheck,
  TdsDeductions,
  StockLedger,
  StockBalance,
  StockSummary,
  BatchExpiry,
  PendingSalesOrders,
  PendingPurchaseOrders,
} as const;
