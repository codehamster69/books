import { t } from 'fyo';
import { routeFilters } from 'src/utils/filters';
import { can, canSee } from 'src/utils/session';
import { fyo } from '../initFyo';
import { isAssistEnabled } from './assist';
import { canOpenPointOfSale, showRetailFeatures } from './retailFeatures';
import { SidebarConfig, SidebarItem, SidebarRoot } from './types';

export function getSidebarConfig(): SidebarConfig {
  const sideBar = getCompleteSidebar();
  return getFilteredSidebar(sideBar);
}

function getFilteredSidebar(sideBar: SidebarConfig): SidebarConfig {
  return sideBar.filter((root) => {
    root.items = root.items?.filter((item) => {
      if (item.hidden !== undefined) {
        return !item.hidden();
      }

      return true;
    });

    if (root.hidden !== undefined) {
      return !root.hidden();
    }

    return true;
  });
}

function getTdsSidebar(): SidebarRoot[] {
  // TDS fields come with the Indian regional schemas.
  const hasTds = !!fyo.schemaMap.PurchaseInvoice?.fields.some(
    (field) => field.fieldname === 'tdsSection'
  );
  if (!hasTds) {
    return [];
  }

  return [
    {
      label: t`TDS / TCS`,
      name: 'tds',
      icon: 'percentage',
      route: '/report/TdsDeductions',
      items: [
        {
          label: t`TDS Deductions`,
          name: 'tds-deductions',
          route: '/report/TdsDeductions',
        },
        {
          label: t`TDS Challans`,
          name: 'tds-challans',
          route: '/list/TdsChallan',
          schemaName: 'TdsChallan',
        },
        {
          label: t`TDS Return (Form 140)`,
          name: 'tds-return',
          route: '/tds-return',
        },
        {
          label: t`TCS Collections`,
          name: 'tcs-collections',
          route: '/report/TcsCollections',
        },
        {
          label: t`TCS Challans`,
          name: 'tcs-challans',
          route: '/list/TcsChallan',
          schemaName: 'TcsChallan',
        },
        {
          label: t`TCS Return (Form 143)`,
          name: 'tcs-return',
          route: '/tcs-return',
        },
      ],
    },
  ];
}

function getPayrollSidebar(): SidebarRoot[] {
  if (!fyo.schemaMap.PayRun || !canSee('PayRun')) {
    return [];
  }

  return [
    {
      label: t`Payroll`,
      name: 'payroll',
      icon: 'customer',
      route: '/list/PayRun',
      items: [
        {
          label: t`Pay Runs`,
          name: 'pay-runs',
          route: '/list/PayRun',
          schemaName: 'PayRun',
        },
        {
          label: t`Employees`,
          name: 'employees',
          route: '/list/Employee',
          schemaName: 'Employee',
        },
        {
          label: t`Payslips`,
          name: 'payslips',
          route: '/payslips',
        },
        {
          label: t`PF, ESI and Tax`,
          name: 'payroll-files',
          route: '/payroll-files',
        },
        {
          label: t`Salary Payments`,
          name: 'salary-payments',
          route: '/list/SalaryPayment',
          schemaName: 'SalaryPayment',
        },
        {
          label: t`PF, ESI and Tax Payments`,
          name: 'payroll-dues',
          route: '/list/PayrollDues',
          schemaName: 'PayrollDues',
        },
        {
          label: t`Employee Advances`,
          name: 'employee-advances',
          route: '/list/EmployeeAdvance',
          schemaName: 'EmployeeAdvance',
        },
        {
          label: t`Income Tax Details`,
          name: 'tax-declarations',
          route: '/list/TaxDeclaration',
          schemaName: 'TaxDeclaration',
        },
        {
          label: t`Salary TDS Return (Form 138)`,
          name: 'salary-tds-return',
          route: '/salary-tds-return',
        },
        {
          label: t`Salary Register`,
          name: 'salary-register',
          route: '/report/SalaryRegister',
        },
        {
          label: t`Employer Cost`,
          name: 'employer-cost',
          route: '/report/EmployerCost',
        },
        {
          label: t`Salary Tax Statement`,
          name: 'salary-tax',
          route: '/report/SalaryTaxStatement',
        },
        {
          label: t`Leave Balance`,
          name: 'leave-balance',
          route: '/report/LeaveBalance',
        },
        {
          label: t`Yearly Bonus`,
          name: 'statutory-bonus',
          route: '/report/StatutoryBonus',
        },
        {
          label: t`Gratuity Owed`,
          name: 'gratuity',
          route: '/report/GratuityLiability',
        },
        {
          label: t`Salary Components`,
          name: 'salary-components',
          route: '/list/SalaryComponent',
          schemaName: 'SalaryComponent',
        },
        {
          label: t`Payroll Settings`,
          name: 'payroll-settings',
          route: '/settings?tab=PayrollSettings',
          hidden: () => !can('settings'),
        },
      ],
    },
  ];
}

function getRegionalSidebar(): SidebarRoot[] {
  const hasGstin = !!fyo.singles?.AccountingSettings?.gstin;
  if (!hasGstin) {
    return [];
  }

  return [
    {
      label: t`GST`,
      name: 'gst',
      icon: 'gst',
      route: '/report/GSTR1',
      items: [
        {
          label: t`GSTR1`,
          name: 'gstr1',
          route: '/report/GSTR1',
        },
        {
          label: t`GSTR2`,
          name: 'gstr2',
          route: '/report/GSTR2',
        },
        {
          label: t`GSTR-3B`,
          name: 'gstr3b',
          route: '/report/GSTR3B',
        },
        {
          label: t`GSTR-9 Annual`,
          name: 'gstr9',
          route: '/report/GSTR9',
        },
        {
          label: t`GSTR-9C Reconciliation`,
          name: 'gstr9c',
          route: '/gstr-9c',
          hidden: () => !!fyo.singles.AccountingSettings?.compositionCategory,
        },
        {
          label: t`CMP-08`,
          name: 'cmp08',
          route: '/report/CMP08',
          hidden: () => !fyo.singles.AccountingSettings?.compositionCategory,
        },
        {
          label: t`GSTR-4 Annual`,
          name: 'gstr4',
          route: '/report/GSTR4',
          hidden: () => !fyo.singles.AccountingSettings?.compositionCategory,
        },
        {
          label: t`GST Check`,
          name: 'gst-check',
          route: '/report/GstCheck',
        },
        {
          label: t`ITC-04 Job Work`,
          name: 'itc-04',
          route: '/report/ITC04',
        },
        {
          label: t`E-invoice & E-way Bill`,
          name: 'e-documents',
          route: '/e-documents',
        },
        {
          label: t`GSTR-2B Reconciliation`,
          name: 'gstr2b-reconciliation',
          route: '/gstr-2b-reconciliation',
        },
        {
          label: t`Bills Unpaid for 180 Days`,
          name: 'unpaid-credit',
          route: '/report/UnpaidCredit',
        },
        {
          label: t`GST Credit Given Back`,
          name: 'itc-reversal',
          route: '/list/ItcReversal',
          schemaName: 'ItcReversal',
        },
        {
          label: t`Invoice Management (IMS)`,
          name: 'ims',
          route: '/ims',
        },
      ],
    },
  ];
}

function getInventorySidebar(): SidebarRoot[] {
  const hasInventory = !!fyo.singles.AccountingSettings?.enableInventory;
  if (!hasInventory) {
    return [];
  }

  return [
    {
      label: t`Inventory`,
      name: 'inventory',
      icon: 'inventory',
      iconSize: '18',
      route: '/list/StockMovement',
      items: [
        {
          label: t`Stock Movement`,
          name: 'stock-movement',
          route: '/list/StockMovement',
          schemaName: 'StockMovement',
        },
        {
          label: t`Bill of Materials`,
          name: 'bill-of-materials',
          route: '/list/BillOfMaterials',
          schemaName: 'BillOfMaterials',
        },
        {
          label: t`Shipment`,
          name: 'shipment',
          route: '/list/Shipment',
          schemaName: 'Shipment',
        },
        {
          label: t`Purchase Receipt`,
          name: 'purchase-receipt',
          route: '/list/PurchaseReceipt',
          schemaName: 'PurchaseReceipt',
        },
        {
          label: t`Landed Cost`,
          name: 'landed-cost',
          route: '/list/LandedCost',
          schemaName: 'LandedCost',
        },
        {
          label: t`Stock Ledger`,
          name: 'stock-ledger',
          route: '/report/StockLedger',
        },
        {
          label: t`Stock Balance`,
          name: 'stock-balance',
          route: '/report/StockBalance',
        },
        {
          label: t`Stock Summary`,
          name: 'stock-summary',
          route: '/report/StockSummary',
        },
        {
          label: t`Stock Ageing`,
          name: 'stock-ageing',
          route: '/report/StockAgeing',
        },
        {
          label: t`Reorder Status`,
          name: 'reorder-status',
          route: '/report/ReorderStatus',
        },
        {
          label: t`Barcode Labels`,
          name: 'barcode-labels',
          route: '/barcode-labels',
        },
        {
          label: t`Batch Expiry`,
          name: 'batch-expiry',
          route: '/report/BatchExpiry',
          hidden: () => !fyo.singles.InventorySettings?.enableBatches,
        },
      ],
    },
  ];
}

function getPOSSidebar() {
  return {
    label: t`POS`,
    name: 'pos',
    route: '/pos',
    icon: 'pos',
    hidden: () => !canOpenPointOfSale(fyo),
  };
}

function getQuickEntrySidebar(): SidebarRoot {
  return {
    label: t`Quick Entry`,
    name: 'quick-entry',
    icon: 'common-entries',
    route: '/voice-entry',
    hidden: () => !isAssistEnabled() || !can('create', 'SalesInvoice'),
    items: [
      { label: t`Voice Entry`, name: 'voice-entry', route: '/voice-entry' },
      { label: t`Scan Bill`, name: 'scan-bill', route: '/scan-bill' },
    ],
  };
}

// The Schedule III Line field comes with the Indian regional schemas.
function hasScheduleThree(): boolean {
  return !!fyo.schemaMap.Account?.fields.some(
    (field) => field.fieldname === 'scheduleLine'
  );
}

function getReportSidebar() {
  return {
    label: t`Reports`,
    name: 'reports',
    icon: 'reports',
    route: '/report/GeneralLedger',
    hidden: () => !can('reports'),
    items: [
      {
        label: t`General Ledger`,
        name: 'general-ledger',
        route: '/report/GeneralLedger',
      },
      {
        label: t`Day Book`,
        name: 'day-book',
        route: '/report/DayBook',
      },
      {
        label: t`Profit And Loss`,
        name: 'profit-and-loss',
        route: '/report/ProfitAndLoss',
      },
      {
        label: t`Item-wise Profit`,
        name: 'item-profit',
        route: '/report/ItemProfit',
        hidden: () => !fyo.singles.AccountingSettings?.enableInventory,
      },
      {
        label: t`Balance Sheet`,
        name: 'balance-sheet',
        route: '/report/BalanceSheet',
      },
      {
        label: t`Balance Sheet (Sch. III)`,
        name: 'balance-sheet-schedule-iii',
        route: '/report/ScheduleBalanceSheet',
        hidden: () => !hasScheduleThree(),
      },
      {
        label: t`P&L (Sch. III)`,
        name: 'profit-and-loss-schedule-iii',
        route: '/report/ScheduleProfitAndLoss',
        hidden: () => !hasScheduleThree(),
      },
      {
        label: t`Group Accounts`,
        name: 'group-accounts',
        route: '/group-accounts',
      },
      {
        label: t`Trial Balance`,
        name: 'trial-balance',
        route: '/report/TrialBalance',
      },
      {
        label: t`Cash Flow`,
        name: 'cash-flow',
        route: '/report/CashFlow',
      },
      {
        label: t`Funds Flow`,
        name: 'funds-flow',
        route: '/report/FundsFlow',
      },
      {
        label: t`Ratio Analysis`,
        name: 'ratio-analysis',
        route: '/report/RatioAnalysis',
      },
      {
        label: t`Cost Centre Summary`,
        name: 'cost-center-summary',
        route: '/report/CostCenterSummary',
        hidden: () => !fyo.singles.AccountingSettings?.enableCostCenters,
      },
      {
        label: t`Budget vs Actual`,
        name: 'budget-vs-actual',
        route: '/report/BudgetVsActual',
        hidden: () => !fyo.singles.AccountingSettings?.enableCostCenters,
      },
      {
        label: t`Depreciation Schedule`,
        name: 'depreciation-schedule',
        route: '/report/DepreciationSchedule',
      },
      {
        label: t`Depreciation (Income Tax)`,
        name: 'income-tax-depreciation',
        route: '/report/IncomeTaxDepreciation',
        hidden: () => !fyo.schemaMap.TaxBlockOpening,
      },
      {
        label: t`Outstanding Receivables`,
        name: 'outstanding-receivables',
        route: '/report/OutstandingReceivables',
      },
      {
        label: t`Outstanding Payables`,
        name: 'outstanding-payables',
        route: '/report/OutstandingPayables',
      },
      {
        label: t`MSME Dues`,
        name: 'msme-dues',
        route: '/report/MsmeDues',
        hidden: () => fyo.singles.SystemSettings?.countryCode !== 'in',
      },
      {
        label: t`Overdue Bills and Interest`,
        name: 'overdue-bills',
        route: '/report/OverdueBills',
      },
      {
        label: t`Post-dated Cheques`,
        name: 'post-dated-cheques',
        route: '/report/PostDatedCheques',
      },
      {
        label: t`Party Statement`,
        name: 'party-statement',
        route: '/report/PartyStatement',
      },
      {
        label: t`Sales Register`,
        name: 'sales-register',
        route: '/report/SalesRegister',
      },
      {
        label: t`Salesman Commission`,
        name: 'salesman-commission',
        route: '/report/SalesmanCommission',
      },
      {
        label: t`Purchase Register`,
        name: 'purchase-register',
        route: '/report/PurchaseRegister',
      },
      {
        label: t`Pending Sales Orders`,
        name: 'pending-sales-orders',
        route: '/report/PendingSalesOrders',
      },
      {
        label: t`Pending Purchase Orders`,
        name: 'pending-purchase-orders',
        route: '/report/PendingPurchaseOrders',
      },
    ],
  };
}

function getCompleteSidebar(): SidebarConfig {
  return [
    {
      label: t`Get Started`,
      name: 'get-started',
      route: '/get-started',
      icon: 'general',
      iconSize: '24',
      iconHeight: 5,
      hidden: () => !!fyo.singles.SystemSettings?.hideGetStarted,
    },
    {
      label: t`Home`,
      name: 'dashboard',
      route: '/',
      icon: 'dashboard',
    },
    {
      label: t`Sales`,
      name: 'sales',
      icon: 'sales',
      route: '/list/SalesInvoice',
      items: [
        {
          label: t`Sales Quotes`,
          name: 'sales-quotes',
          route: '/list/SalesQuote',
          schemaName: 'SalesQuote',
        },
        {
          label: t`Sales Orders`,
          name: 'sales-orders',
          route: '/list/SalesOrder',
          schemaName: 'SalesOrder',
        },
        {
          label: t`Sales Invoices`,
          name: 'sales-invoices',
          route: '/list/SalesInvoice',
          schemaName: 'SalesInvoice',
        },
        {
          label: t`Sales Payments`,
          name: 'payments',
          route: `/list/Payment/${t`Sales Payments`}`,
          schemaName: 'Payment',
          filters: routeFilters.SalesPayments,
        },
        {
          label: t`Customers`,
          name: 'customers',
          route: `/list/Party/${t`Customers`}`,
          schemaName: 'Party',
          filters: routeFilters.Customers,
        },
        {
          label: t`Salesmen`,
          name: 'sales-persons',
          route: '/list/SalesPerson',
          schemaName: 'SalesPerson',
        },
        {
          label: t`Sales Items`,
          name: 'sales-items',
          route: `/list/Item/${t`Sales Items`}`,
          schemaName: 'Item',
          filters: routeFilters.SalesItems,
        },
        {
          label: t`Loyalty Program`,
          name: 'loyalty-program',
          route: '/list/LoyaltyProgram',
          schemaName: 'LoyaltyProgram',
          hidden: () => !showRetailFeatures(fyo),
        },
        {
          label: t`Lead`,
          name: 'lead',
          route: '/list/Lead',
          schemaName: 'Lead',
          hidden: () => !showRetailFeatures(fyo),
        },
        {
          label: t`Pricing Rule`,
          name: 'pricing-rule',
          route: '/list/PricingRule',
          schemaName: 'PricingRule',
          hidden: () => !showRetailFeatures(fyo),
        },
        {
          label: t`Coupon Code`,
          name: 'coupon-code',
          route: `/list/CouponCode`,
          schemaName: 'CouponCode',
          hidden: () => !showRetailFeatures(fyo),
        },
      ] as SidebarItem[],
    },
    {
      label: t`Purchases`,
      name: 'purchases',
      icon: 'purchase',
      route: '/list/PurchaseInvoice',
      items: [
        {
          label: t`Purchase Orders`,
          name: 'purchase-orders',
          route: '/list/PurchaseOrder',
          schemaName: 'PurchaseOrder',
        },
        {
          label: t`Purchase Invoices`,
          name: 'purchase-invoices',
          route: '/list/PurchaseInvoice',
          schemaName: 'PurchaseInvoice',
        },
        {
          label: t`Bills of Entry (Imports)`,
          name: 'bills-of-entry',
          route: '/list/BillOfEntry',
          schemaName: 'BillOfEntry',
          hidden: () => !fyo.schemaMap.BillOfEntry,
        },
        {
          label: t`Purchase Payments`,
          name: 'payments',
          route: `/list/Payment/${t`Purchase Payments`}`,
          schemaName: 'Payment',
          filters: routeFilters.PurchasePayments,
        },
        {
          label: t`Suppliers`,
          name: 'suppliers',
          route: `/list/Party/${t`Suppliers`}`,
          schemaName: 'Party',
          filters: routeFilters.Suppliers,
        },
        {
          label: t`Purchase Items`,
          name: 'purchase-items',
          route: `/list/Item/${t`Purchase Items`}`,
          schemaName: 'Item',
          filters: routeFilters.PurchaseItems,
        },
      ] as SidebarItem[],
    },
    {
      label: t`Parties & Items`,
      name: 'common-entries',
      icon: 'common-entries',
      route: '/list/JournalEntry',
      items: [
        {
          label: t`Journal Entry`,
          name: 'journal-entry',
          route: '/list/JournalEntry',
          schemaName: 'JournalEntry',
        },
        {
          label: t`Fixed Assets`,
          name: 'fixed-assets',
          route: '/list/FixedAsset',
          schemaName: 'FixedAsset',
        },
        {
          label: t`Tax Block Opening Values`,
          name: 'tax-block-openings',
          route: '/list/TaxBlockOpening',
          schemaName: 'TaxBlockOpening',
          hidden: () => !fyo.schemaMap.TaxBlockOpening,
        },
        {
          label: t`Forex Revaluation`,
          name: 'forex-revaluation',
          route: '/forex-revaluation',
        },
        {
          label: t`Recurring Vouchers`,
          name: 'recurring-vouchers',
          route: '/list/RecurringVoucher',
          schemaName: 'RecurringVoucher',
        },
        {
          label: t`All Parties`,
          name: 'party',
          route: '/list/Party',
          schemaName: 'Party',
          filters: { role: ['in', ['Customer', 'Supplier', 'Both']] },
        },
        {
          label: t`Items`,
          name: 'common-items',
          route: `/list/Item/${t`Items`}`,
          schemaName: 'Item',
          filters: { for: 'Both' },
        },
        {
          label: t`Price List`,
          name: 'price-list',
          route: '/list/PriceList',
          schemaName: 'PriceList',
          hidden: () => !fyo.singles.AccountingSettings?.enablePriceList,
        },
      ] as SidebarItem[],
    },
    getReportSidebar(),
    getQuickEntrySidebar(),
    getInventorySidebar(),
    getPOSSidebar(),
    getRegionalSidebar(),
    getTdsSidebar(),
    getPayrollSidebar(),
    {
      label: t`Setup`,
      name: 'setup',
      icon: 'settings',
      route: '/chart-of-accounts',
      hidden: () => !can('setup'),
      items: [
        {
          label: t`Chart of Accounts`,
          name: 'chart-of-accounts',
          route: '/chart-of-accounts',
        },
        {
          label: t`Cost Centres`,
          name: 'cost-centers',
          route: '/list/CostCenter',
          schemaName: 'CostCenter',
          hidden: () => !fyo.singles.AccountingSettings?.enableCostCenters,
        },
        {
          label: t`Budgets`,
          name: 'budgets',
          route: '/list/Budget',
          schemaName: 'Budget',
          hidden: () => !fyo.singles.AccountingSettings?.enableCostCenters,
        },
        {
          label: t`Tax Templates`,
          name: 'taxes',
          route: '/list/Tax',
          schemaName: 'Tax',
        },
        {
          label: t`Import Wizard`,
          name: 'import-wizard',
          route: '/import-wizard',
          hidden: () => !can('import'),
        },
        {
          label: t`Import from Tally`,
          name: 'import-from-tally',
          route: '/import-from-tally',
        },
        {
          label: t`Export to Tally`,
          name: 'export-to-tally',
          route: '/export-to-tally',
        },
        {
          label: t`Import from Busy`,
          name: 'import-from-busy',
          route: '/import-from-busy',
        },
        {
          label: t`Bank Reconciliation`,
          name: 'bank-reconciliation',
          route: '/bank-reconciliation',
        },
        {
          label: t`Bill Designer`,
          name: 'bill-designer',
          route: '/bill-designer',
          hidden: () => !can('settings'),
        },
        {
          label: t`Print Templates`,
          name: 'print-template',
          route: `/list/PrintTemplate/${t`Print Templates`}`,
        },
        {
          label: t`Customize Form`,
          name: 'customize-form',
          // route: `/customize-form`,
          route: `/list/CustomForm/${t`Customize Form`}`,
          hidden: () =>
            !fyo.singles.AccountingSettings?.enableFormCustomization,
        },
        {
          label: t`Settings`,
          name: 'settings',
          route: '/settings',
          hidden: () => !can('settings'),
        },
      ] as SidebarItem[],
    },
  ].flat();
}
