/**
 * The default Schedule III line of each account, from its name, its groups,
 * its account type and root type, for the default Indian chart and Tally
 * style group names. A line chosen on the account, or else on its nearest
 * group, wins. What cannot be told apart goes to the "Other ..." line of its
 * section and is marked unsure, so that it is shown for checking.
 */
import type { AccountMeta } from 'reports/financials';
import { LineKey, LINE_MAP } from './lines';

/**
 * `tradePayables` is split by the supplier's MSME type; `unbilled` is goods
 * received and not billed; `tax` and `bank` change sides with their balance.
 */
export type Target = LineKey | 'tradePayables' | 'unbilled' | 'tax' | 'bank';

export type Classification = {
  target: Target;
  unsure: boolean;
  chosen: boolean;
};

export const AUTOMATIC = 'Automatic';

type Rule = [RegExp, Target];

/** Tried on the account's own name, then each group above it */
const balanceSheetRules: Record<'Asset' | 'Liability', Rule[]> = {
  Asset: [
    [/^capital work[- ]?in[- ]?progress$|^cwip$/, 'capitalWorkInProgress'],
    [/^intangible assets? under development$/, 'intangiblesUnderDevelopment'],
    [/^intangible assets?$/, 'intangibleAssets'],
    [/^deferred tax assets?\b/, 'deferredTaxAssets'],
    [/^current investments?$/, 'currentInvestments'],
    [/^investments?$/, 'nonCurrentInvestments'],
    [/^capital advances?$/, 'longTermLoans'],
    [/^(sundry )?debtors$|^accounts? receivables?$/, 'tradeReceivables'],
    [/^stock[- ](assets|in[- ]hand)$/, 'inventories'],
    [/^cash[- ]in[- ]hand$|^bank accounts?$/, 'cash'],
    [/^loans (and|&) advances( \(assets?\))?$/, 'shortTermLoans'],
    [/^tax assets$|^duties (and|&) taxes$/, 'tax'],
    [/^security deposits?$/, 'otherNonCurrentAssets'],
    [/^fixed assets$/, 'propertyPlantEquipment'],
  ],
  Liability: [
    [
      /^(equity |preference )?share capital\b|^shareholders'? funds?$/,
      'shareCapital',
    ],
    [/^share application money\b/, 'shareApplication'],
    [/share warrants?$/, 'shareWarrants'],
    [/^reserves (and|&) surplus$|^securities premium\b|\breserve$/, 'reserves'],
    [/^deferred tax liabilit/, 'deferredTaxLiabilities'],
    [/^provision for (gratuity|leave)/, 'longTermProvisions'],
    [/^provision for\b|^provisions$/, 'shortTermProvisions'],
    [/^(salary|salaries|wages|payroll) payable$/, 'otherCurrentLiabilities'],
    [/^(sundry )?creditors$|^accounts? payables?$/, 'tradePayables'],
    [/^duties (and|&) taxes$/, 'tax'],
    // What the lender can ask for at any time is short-term, even when the
    // account is under Secured or Unsecured Loans.
    [
      /^bank (od|occ)\b|\boverdraft\b|\bcash credit\b|\bdemand loans?\b|\bon demand\b|\bworking capital\b|^(od|cc|occ) (account|a\/c|limit)\b/,
      'shortTermBorrowings',
    ],
    [
      /^(secured|unsecured) loans$|^loans \(liabilit(y|ies)\)$/,
      'longTermBorrowings',
    ],
  ],
};

const profitAndLossRules: Record<'Income' | 'Expense', Rule[]> = {
  Income: [
    [/^(sales|services?)( accounts?)?$|^direct incomes?$/, 'revenue'],
    [/^indirect incomes?$/, 'otherIncome'],
  ],
  Expense: [
    [/^deferred tax\b/, 'deferredTax'],
    [/^(provision for )?(income[- ]?tax|current tax)\b/, 'currentTax'],
    [/^(cost of )?(raw )?materials? consumed$/, 'materialsConsumed'],
    [/^purchases?( accounts?)?$/, 'purchases'],
    [
      /^(salary|salaries|wages|bonus|gratuity|staff welfare|employee|employer|provident fund|esic? contribution|directors?'? remuneration)\b/,
      'employeeBenefits',
    ],
    [
      /^(finance costs?|interest)$|^interest (paid|expenses?|on .*loan.*)$|^bank interest\b/,
      'financeCosts',
    ],
    [/^depreciation\b|^amorti[sz]ation\b/, 'depreciation'],
    [/^(direct|indirect) expenses?$/, 'otherExpenses'],
  ],
};

const GOODS_TYPES = ['Cost of Goods Sold'];
const STOCK_GOODS_TYPES = [
  'Expenses Included In Valuation',
  'Stock Adjustment',
];

export function classify(
  account: AccountMeta,
  choices: Map<string, string>,
  stockTracked: boolean
): Classification {
  const isProfitAndLoss = ['Income', 'Expense'].includes(account.rootType);
  const statement = isProfitAndLoss ? 'ProfitAndLoss' : 'BalanceSheet';
  let ignoredChoice = false;
  for (const name of [account.name, ...account.ancestors]) {
    const choice = choices.get(name);
    if (!choice || choice === AUTOMATIC) {
      continue;
    }

    const lineStatement =
      choice === 'tradePayables'
        ? 'BalanceSheet'
        : LINE_MAP[choice as LineKey]?.statement;
    if (lineStatement === statement) {
      return { target: choice as Target, unsure: false, chosen: true };
    }

    // An income or expense account can't go on the Balance Sheet, nor the
    // other way round: the two sides would stop agreeing.
    ignoredChoice = true;
    break;
  }

  const result = getDefault(account, stockTracked);
  return {
    ...result,
    unsure: result.unsure || ignoredChoice,
    chosen: false,
  };
}

function getDefault(
  account: AccountMeta,
  stockTracked: boolean
): { target: Target; unsure: boolean } {
  const sure = (target: Target) => ({ target, unsure: false });
  const unsure = (target: Target) => ({ target, unsure: true });
  const { accountType } = account;
  const names = [account.name, ...account.ancestors].map((n) =>
    n.trim().toLowerCase().replace(/\s+/g, ' ')
  );
  const byName = (rules: Rule[]) => {
    for (const name of names) {
      const rule = rules.find(([pattern]) => pattern.test(name));
      if (rule) {
        return rule[1];
      }
    }
  };

  if (account.rootType === 'Income' || account.rootType === 'Expense') {
    if (account.rootType === 'Expense') {
      if (
        GOODS_TYPES.includes(accountType) ||
        (stockTracked && STOCK_GOODS_TYPES.includes(accountType))
      ) {
        return sure('purchases');
      }

      if (accountType === 'Depreciation') {
        return sure('depreciation');
      }
    }

    const target = byName(profitAndLossRules[account.rootType]);
    return target
      ? sure(target)
      : unsure(account.rootType === 'Income' ? 'otherIncome' : 'otherExpenses');
  }

  if (accountType === 'Stock Received But Not Billed') {
    return sure('unbilled');
  }

  if (accountType === 'Tax') {
    return sure('tax');
  }

  if (accountType === 'Bank') {
    return sure('bank');
  }

  if (account.rootType === 'Equity') {
    const target = byName(balanceSheetRules.Liability);
    return target === 'shareCapital' ||
      target === 'shareApplication' ||
      target === 'shareWarrants' ||
      target === 'reserves'
      ? sure(target)
      : unsure('reserves');
  }

  const rootType = account.rootType as 'Asset' | 'Liability';
  if (rootType === 'Asset') {
    const named = byName(balanceSheetRules.Asset);
    // Goodwill, software and the like are intangible only as fixed assets.
    if (
      (accountType === 'Fixed Asset' || names.includes('fixed assets')) &&
      /^(goodwill|computer software|software|patents?|trade ?marks?|copyrights?|brands?|licen[cs]es?)$/.test(
        names[0]
      )
    ) {
      return sure('intangibleAssets');
    }

    if (named && named !== 'propertyPlantEquipment') {
      return sure(named);
    }

    if (
      named ||
      accountType === 'Fixed Asset' ||
      accountType === 'Accumulated Depreciation'
    ) {
      return sure('propertyPlantEquipment');
    }

    if (accountType === 'Cash') {
      return sure('cash');
    }

    if (accountType === 'Receivable') {
      return sure('tradeReceivables');
    }

    if (accountType === 'Stock') {
      return sure('inventories');
    }

    return unsure('otherCurrentAssets');
  }

  const named = byName(balanceSheetRules.Liability);
  if (named) {
    return sure(named);
  }

  if (accountType === 'Payable') {
    return sure('tradePayables');
  }

  if (names.includes('capital account')) {
    return unsure('reserves');
  }

  return unsure('otherCurrentLiabilities');
}
