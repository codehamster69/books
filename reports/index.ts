import { BatchExpiry } from './BatchExpiry/BatchExpiry';
import { BalanceSheet } from './BalanceSheet/BalanceSheet';
import { BankReconciliation } from './BankReconciliation/BankReconciliation';
import {
  BudgetVsActual,
  CostCenterSummary,
} from './CostCenter/CostCenterReports';
import { DayBook } from './DayBook/DayBook';
import { DepreciationSchedule } from './Depreciation/DepreciationSchedule';
import { IncomeTaxDepreciation } from './Depreciation/IncomeTaxDepreciation';
import { GeneralLedger } from './GeneralLedger/GeneralLedger';
import { GSTR1 } from './GoodsAndServiceTax/GSTR1';
import { GSTR2 } from './GoodsAndServiceTax/GSTR2';
import { GSTR3B } from './GoodsAndServiceTax/GSTR3B';
import { CMP08, GSTR4, GSTR9 } from './GoodsAndServiceTax/AnnualReturns';
import { GstCheck } from './GoodsAndServiceTax/GstCheck';
import { ITC04 } from './JobWork/ITC04';
import { MsmeDues } from './MsmeDues/MsmeDues';
import { UnpaidCredit } from './UnpaidCredit/UnpaidCredit';
import {
  OutstandingPayables,
  OutstandingReceivables,
} from './Outstanding/Outstanding';
import {
  PendingPurchaseOrders,
  PendingSalesOrders,
} from './PendingOrders/PendingOrders';
import { OverdueBills } from './OverdueBills/OverdueBills';
import * as payrollReports from './Payroll';
import { PostDatedCheques } from './PostDatedCheques/PostDatedCheques';
import { PartyStatement } from './PartyStatement/PartyStatement';
import { PurchaseRegister, SalesRegister } from './Registers/Registers';
import { SalesmanCommission } from './SalesmanCommission/SalesmanCommission';
import {
  ScheduleBalanceSheet,
  ScheduleProfitAndLoss,
} from './ScheduleIII/ScheduleIII';
import { CashFlow } from './CashFlow/CashFlow';
import { RatioAnalysis } from './RatioAnalysis/RatioAnalysis';
import { FundsFlowReport } from './FundsFlow/FundsFlow';
import { ProfitAndLoss } from './ProfitAndLoss/ProfitAndLoss';
import { TcsCollections } from './TcsCollections/TcsCollections';
import { TdsDeductions } from './TdsDeductions/TdsDeductions';
import { TrialBalance } from './TrialBalance/TrialBalance';
import { StockBalance } from './inventory/StockBalance';
import { StockLedger } from './inventory/StockLedger';
import { StockSummary } from './inventory/StockSummary';
import { ItemProfit } from './ItemProfit/ItemProfit';
import { ReorderStatus } from './ReorderStatus/ReorderStatus';
import { StockAgeing } from './StockAgeing/StockAgeing';

export const reports = {
  GeneralLedger,
  DayBook,
  ProfitAndLoss,
  BalanceSheet,
  ScheduleBalanceSheet,
  ScheduleProfitAndLoss,
  TrialBalance,
  CashFlow,
  RatioAnalysis,
  FundsFlow: FundsFlowReport,
  CostCenterSummary,
  BudgetVsActual,
  DepreciationSchedule,
  IncomeTaxDepreciation,
  OutstandingReceivables,
  OutstandingPayables,
  MsmeDues,
  UnpaidCredit,
  OverdueBills,
  PartyStatement,
  SalesRegister,
  PurchaseRegister,
  SalesmanCommission,
  BankReconciliation,
  PostDatedCheques,
  GSTR1,
  GSTR2,
  GSTR3B,
  GSTR9,
  CMP08,
  GSTR4,
  GstCheck,
  ITC04,
  TdsDeductions,
  TcsCollections,
  StockLedger,
  StockBalance,
  StockSummary,
  BatchExpiry,
  ReorderStatus,
  StockAgeing,
  ItemProfit,
  PendingSalesOrders,
  PendingPurchaseOrders,
  ...payrollReports,
} as const;
