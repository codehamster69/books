import { ModelMap } from 'fyo/model/types';
import { Account } from './baseModels/Account/Account';
import { AccountingLedgerEntry } from './baseModels/AccountingLedgerEntry/AccountingLedgerEntry';
import { AccountingSettings } from './baseModels/AccountingSettings/AccountingSettings';
import { Address } from './baseModels/Address/Address';
import { Defaults } from './baseModels/Defaults/Defaults';
import { Item } from './baseModels/Item/Item';
import { Budget, BudgetAccount } from './baseModels/Budget/Budget';
import { CostCenter } from './baseModels/CostCenter/CostCenter';
import { FixedAsset } from './baseModels/FixedAsset/FixedAsset';
import { JournalEntry } from './baseModels/JournalEntry/JournalEntry';
import { JournalEntryAccount } from './baseModels/JournalEntryAccount/JournalEntryAccount';
import { Misc } from './baseModels/Misc';
import { RecurringVoucher } from './baseModels/RecurringVoucher/RecurringVoucher';
import { SalesPerson } from './baseModels/SalesPerson/SalesPerson';
import { Party } from './baseModels/Party/Party';
import { LoyaltyProgram } from './baseModels/LoyaltyProgram/LoyaltyProgram';
import { LoyaltyPointEntry } from './baseModels/LoyaltyPointEntry/LoyaltyPointEntry';
import { CollectionRulesItems } from './baseModels/CollectionRulesItems/CollectionRulesItems';
import { Lead } from './baseModels/Lead/Lead';
import { AppliedCouponCodes } from './baseModels/AppliedCouponCodes/AppliedCouponCodes';
import { CouponCode } from './baseModels/CouponCode/CouponCode';
import { Payment } from './baseModels/Payment/Payment';
import { PaymentMethod } from './baseModels/PaymentMethod/PaymentMethod';
import { PaymentFor } from './baseModels/PaymentFor/PaymentFor';
import { BankStatement } from './baseModels/BankStatement/BankStatement';
import { BankStatementLine } from './baseModels/BankStatement/BankStatementLine';
import { PriceList } from './baseModels/PriceList/PriceList';
import { PriceListItem } from './baseModels/PriceList/PriceListItem';
import { PricingRule } from './baseModels/PricingRule/PricingRule';
import { PricingRuleItem } from './baseModels/PricingRuleItem/PricingRuleItem';
import { PrintSettings } from './baseModels/PrintSettings/PrintSettings';
import { PrintTemplate } from './baseModels/PrintTemplate';
import { PurchaseInvoice } from './baseModels/PurchaseInvoice/PurchaseInvoice';
import { PurchaseInvoiceItem } from './baseModels/PurchaseInvoiceItem/PurchaseInvoiceItem';
import { SalesInvoice } from './baseModels/SalesInvoice/SalesInvoice';
import { SalesInvoiceItem } from './baseModels/SalesInvoiceItem/SalesInvoiceItem';
import { SalesQuote } from './baseModels/SalesQuote/SalesQuote';
import { SalesQuoteItem } from './baseModels/SalesQuoteItem/SalesQuoteItem';
import {
  PurchaseOrder,
  PurchaseOrderItem,
  SalesOrder,
  SalesOrderItem,
} from './baseModels/Order/Order';
import { SetupWizard } from './baseModels/SetupWizard/SetupWizard';
import { ItemGroup } from './baseModels/ItemGroup/ItemGroup';
import { Tax } from './baseModels/Tax/Tax';
import { TaxSummary } from './baseModels/TaxSummary/TaxSummary';
import { Batch } from './inventory/Batch';
import { InventorySettings } from './inventory/InventorySettings';
import { LandedCost } from './inventory/LandedCost';
import { Location } from './inventory/Location';
import { PurchaseReceipt } from './inventory/PurchaseReceipt';
import { PurchaseReceiptItem } from './inventory/PurchaseReceiptItem';
import { SerialNumber } from './inventory/SerialNumber';
import { Shipment } from './inventory/Shipment';
import { ShipmentItem } from './inventory/ShipmentItem';
import { StockLedgerEntry } from './inventory/StockLedgerEntry';
import { StockMovement } from './inventory/StockMovement';
import { StockMovementItem } from './inventory/StockMovementItem';
import { BillOfMaterials } from './inventory/BillOfMaterials';
import { ClosingAmounts } from './inventory/Point of Sale/ClosingAmounts';
import { ClosingCash } from './inventory/Point of Sale/ClosingCash';
import { OpeningAmounts } from './inventory/Point of Sale/OpeningAmounts';
import { OpeningCash } from './inventory/Point of Sale/OpeningCash';
import { POSSettings } from './inventory/Point of Sale/POSSettings';
import { POSProfile } from './baseModels/POSProfile/PosProfile';
import { POSOpeningShift } from './inventory/Point of Sale/POSOpeningShift';
import { POSClosingShift } from './inventory/Point of Sale/POSClosingShift';
import { ItemEnquiry } from './baseModels/ItemEnquiry/ItemEnquiry';

export const models = {
  Account,
  AccountingLedgerEntry,
  AccountingSettings,
  Address,
  Batch,
  Defaults,
  Item,
  ItemGroup,
  ItemEnquiry,
  JournalEntry,
  JournalEntryAccount,
  CostCenter,
  RecurringVoucher,
  SalesPerson,
  FixedAsset,
  Budget,
  BudgetAccount,
  Misc,
  Lead,
  Party,
  LoyaltyProgram,
  LoyaltyPointEntry,
  CollectionRulesItems,
  CouponCode,
  Payment,
  PaymentMethod,
  PaymentFor,
  BankStatement,
  BankStatementLine,
  PrintSettings,
  PriceList,
  PriceListItem,
  PricingRule,
  PricingRuleItem,
  PurchaseInvoice,
  PurchaseInvoiceItem,
  SalesInvoice,
  SalesInvoiceItem,
  AppliedCouponCodes,
  SalesQuote,
  SalesQuoteItem,
  SalesOrder,
  SalesOrderItem,
  PurchaseOrder,
  PurchaseOrderItem,
  SerialNumber,
  SetupWizard,
  PrintTemplate,
  Tax,
  TaxSummary,
  // Inventory Models
  LandedCost,
  InventorySettings,
  StockMovement,
  BillOfMaterials,
  StockMovementItem,
  StockLedgerEntry,
  Location,
  Shipment,
  ShipmentItem,
  PurchaseReceipt,
  PurchaseReceiptItem,
  // POS Models
  ClosingAmounts,
  ClosingCash,
  OpeningAmounts,
  OpeningCash,
  POSSettings,
  POSProfile,
  POSOpeningShift,
  POSClosingShift,
} as ModelMap;

export async function getRegionalModels(
  countryCode: string
): Promise<ModelMap> {
  if (countryCode !== 'in') {
    return {};
  }

  const { Address } = await import('./regionalModels/in/Address');
  const { Account } = await import('./regionalModels/in/Account');
  const { Party } = await import('./regionalModels/in/Party');
  const { PurchaseInvoice } = await import(
    './regionalModels/in/PurchaseInvoice'
  );
  const { PurchaseInvoiceItem } = await import(
    './regionalModels/in/PurchaseInvoiceItem'
  );
  const { BillOfEntry } = await import('./regionalModels/in/BillOfEntry');
  const { BillOfEntryItem } = await import(
    './regionalModels/in/BillOfEntryItem'
  );
  const { ItcReversal } = await import('./regionalModels/in/ItcReversal');
  const { TdsChallan } = await import('./regionalModels/in/TdsChallan');
  const { TcsChallan } = await import('./regionalModels/in/TcsChallan');
  const { Item } = await import('./regionalModels/in/Item');
  const { TaxBlockOpening } = await import(
    './regionalModels/in/TaxBlockOpening'
  );
  const { SalesInvoice } = await import('./regionalModels/in/SalesInvoice');
  const { Gstr9cStatement } = await import(
    './regionalModels/in/Gstr9cStatement'
  );
  const { payrollModels } = await import('./regionalModels/in/payroll');
  return {
    ...payrollModels,
    Account,
    Address,
    Party,
    PurchaseInvoice,
    PurchaseInvoiceItem,
    BillOfEntry,
    BillOfEntryItem,
    ItcReversal,
    SalesInvoice,
    Item,
    TdsChallan,
    TcsChallan,
    TaxBlockOpening,
    Gstr9cStatement,
  };
}
