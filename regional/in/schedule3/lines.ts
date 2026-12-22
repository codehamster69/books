/**
 * Line items of the Balance Sheet (Part I) and the Statement of Profit and
 * Loss (Part II) in Schedule III, Division I of the Companies Act, 2013, as
 * amended by G.S.R. 207(E) of 24 March 2021, in the order the forms print
 * them. Wording follows the ICAI Guidance Note on Division I (January 2022).
 */
import { t } from 'fyo';

export type Section =
  | 'shareholders'
  | 'shareApplication'
  | 'nonCurrentLiabilities'
  | 'currentLiabilities'
  | 'nonCurrentAssets'
  | 'currentAssets'
  | 'income'
  | 'expenses'
  | 'exceptional'
  | 'extraordinary'
  | 'tax'
  | 'discontinuing';

export type Statement = 'BalanceSheet' | 'ProfitAndLoss';

export type Line = {
  key: LineKey;
  label: string;
  section: Section;
  statement: Statement;
  /** 1 when the line's figure is a credit balance, -1 when a debit one */
  sign: 1 | -1;
};

export type LineKey =
  | 'shareCapital'
  | 'reserves'
  | 'shareWarrants'
  | 'shareApplication'
  | 'longTermBorrowings'
  | 'deferredTaxLiabilities'
  | 'otherLongTermLiabilities'
  | 'longTermProvisions'
  | 'shortTermBorrowings'
  | 'tradePayablesMsme'
  | 'tradePayablesOthers'
  | 'otherCurrentLiabilities'
  | 'shortTermProvisions'
  | 'propertyPlantEquipment'
  | 'intangibleAssets'
  | 'capitalWorkInProgress'
  | 'intangiblesUnderDevelopment'
  | 'nonCurrentInvestments'
  | 'deferredTaxAssets'
  | 'longTermLoans'
  | 'otherNonCurrentAssets'
  | 'currentInvestments'
  | 'inventories'
  | 'tradeReceivables'
  | 'cash'
  | 'shortTermLoans'
  | 'otherCurrentAssets'
  | 'revenue'
  | 'otherIncome'
  | 'materialsConsumed'
  | 'purchases'
  | 'inventoryChanges'
  | 'employeeBenefits'
  | 'financeCosts'
  | 'depreciation'
  | 'otherExpenses'
  | 'exceptionalItems'
  | 'extraordinaryItems'
  | 'currentTax'
  | 'deferredTax'
  | 'discontinuingProfit'
  | 'discontinuingTax';

const CREDIT_SECTIONS: Section[] = [
  'shareholders',
  'shareApplication',
  'nonCurrentLiabilities',
  'currentLiabilities',
  'income',
];

const balanceSheet: [LineKey, string, Section][] = [
  ['shareCapital', t`Share capital`, 'shareholders'],
  ['reserves', t`Reserves and surplus`, 'shareholders'],
  ['shareWarrants', t`Money received against share warrants`, 'shareholders'],
  [
    'shareApplication',
    t`Share application money pending allotment`,
    'shareApplication',
  ],
  ['longTermBorrowings', t`Long-term borrowings`, 'nonCurrentLiabilities'],
  [
    'deferredTaxLiabilities',
    t`Deferred tax liabilities (net)`,
    'nonCurrentLiabilities',
  ],
  [
    'otherLongTermLiabilities',
    t`Other long-term liabilities`,
    'nonCurrentLiabilities',
  ],
  ['longTermProvisions', t`Long-term provisions`, 'nonCurrentLiabilities'],
  ['shortTermBorrowings', t`Short-term borrowings`, 'currentLiabilities'],
  [
    'tradePayablesMsme',
    t`Total outstanding dues of micro enterprises and small enterprises`,
    'currentLiabilities',
  ],
  [
    'tradePayablesOthers',
    t`Total outstanding dues of creditors other than micro enterprises and small enterprises`,
    'currentLiabilities',
  ],
  [
    'otherCurrentLiabilities',
    t`Other current liabilities`,
    'currentLiabilities',
  ],
  ['shortTermProvisions', t`Short-term provisions`, 'currentLiabilities'],
  [
    'propertyPlantEquipment',
    t`Property, Plant and Equipment`,
    'nonCurrentAssets',
  ],
  ['intangibleAssets', t`Intangible assets`, 'nonCurrentAssets'],
  ['capitalWorkInProgress', t`Capital work-in-progress`, 'nonCurrentAssets'],
  [
    'intangiblesUnderDevelopment',
    t`Intangible assets under development`,
    'nonCurrentAssets',
  ],
  ['nonCurrentInvestments', t`Non-current investments`, 'nonCurrentAssets'],
  ['deferredTaxAssets', t`Deferred tax assets (net)`, 'nonCurrentAssets'],
  ['longTermLoans', t`Long-term loans and advances`, 'nonCurrentAssets'],
  ['otherNonCurrentAssets', t`Other non-current assets`, 'nonCurrentAssets'],
  ['currentInvestments', t`Current investments`, 'currentAssets'],
  ['inventories', t`Inventories`, 'currentAssets'],
  ['tradeReceivables', t`Trade receivables`, 'currentAssets'],
  ['cash', t`Cash and cash equivalents`, 'currentAssets'],
  ['shortTermLoans', t`Short-term loans and advances`, 'currentAssets'],
  ['otherCurrentAssets', t`Other current assets`, 'currentAssets'],
];

const profitAndLoss: [LineKey, string, Section, (1 | -1)?][] = [
  ['revenue', t`Revenue from operations`, 'income'],
  ['otherIncome', t`Other income`, 'income'],
  ['materialsConsumed', t`Cost of materials consumed`, 'expenses'],
  ['purchases', t`Purchases of Stock-in-Trade`, 'expenses'],
  [
    'inventoryChanges',
    t`Changes in inventories of finished goods, work-in-progress and Stock-in-Trade`,
    'expenses',
  ],
  ['employeeBenefits', t`Employee benefits expense`, 'expenses'],
  ['financeCosts', t`Finance costs`, 'expenses'],
  ['depreciation', t`Depreciation and amortization expense`, 'expenses'],
  ['otherExpenses', t`Other expenses`, 'expenses'],
  ['exceptionalItems', t`Exceptional items`, 'exceptional'],
  ['extraordinaryItems', t`Extraordinary items`, 'extraordinary'],
  ['currentTax', t`Current tax`, 'tax'],
  ['deferredTax', t`Deferred tax`, 'tax'],
  [
    'discontinuingProfit',
    t`Profit/(loss) from discontinuing operations`,
    'discontinuing',
    1,
  ],
  [
    'discontinuingTax',
    t`Tax expense of discontinuing operations`,
    'discontinuing',
  ],
];

export const LINES: Line[] = [
  ...balanceSheet.map(([key, label, section]) => ({
    key,
    label,
    section,
    statement: 'BalanceSheet' as const,
    sign: CREDIT_SECTIONS.includes(section) ? (1 as const) : (-1 as const),
  })),
  ...profitAndLoss.map(([key, label, section, sign]) => ({
    key,
    label,
    section,
    statement: 'ProfitAndLoss' as const,
    sign: sign ?? (CREDIT_SECTIONS.includes(section) ? 1 : -1),
  })),
];

export const LINE_MAP = Object.fromEntries(
  LINES.map((line) => [line.key, line])
) as Record<LineKey, Line>;
