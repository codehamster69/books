import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import getCommonExportActions from 'reports/commonExporter';
import {
  AccountMeta,
  dayAfter,
  getAccountMeta,
  getNetBalances,
  isCapital,
  isCurrentAsset,
  isCurrentLiability,
  isDirectExpense,
  isDirectIncome,
  isLoan,
  isStock,
  sumWhere,
} from 'reports/financials';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

export type Ratios = {
  currentAssets: number;
  currentLiabilities: number;
  workingCapital: number;
  stock: number;
  receivables: number;
  payables: number;
  loans: number;
  capital: number;
  sales: number;
  purchases: number;
  grossProfit: number;
  netProfit: number;
  totalIncome: number;
  currentRatio: number | null;
  quickRatio: number | null;
  debtEquity: number | null;
  grossProfitPercent: number | null;
  netProfitPercent: number | null;
  returnOnInvestment: number | null;
  receivableDays: number | null;
  payableDays: number | null;
  inventoryTurnover: number | null;
};

const round = (value: number, places = 2) =>
  Math.round(value * 10 ** places) / 10 ** places;
const ratio = (a: number, b: number) => (b ? round(a / b) : null);

/**
 * Key ratios as in Tally's Ratio Analysis: balance sheet figures as of the
 * To Date, profit and loss figures for the period.
 */
export async function getRatios(
  fyo: Fyo,
  options: { fromDate: string; toDate: string }
): Promise<Ratios> {
  const meta = await getAccountMeta(fyo);
  const end = dayAfter(options.toDate);
  // Ledger ranges must not overlap, so the as-of balances are built from
  // the balances before the period plus the period itself.
  const [before, period] = await getNetBalances(fyo, [
    { fromDate: '0001-01-01', toDate: options.fromDate },
    { fromDate: options.fromDate, toDate: end },
  ]);
  const asOf = new Map(before);
  for (const [account, value] of period) {
    asOf.set(account, (asOf.get(account) ?? 0) + value);
  }

  const sum = (
    balances: Map<string, number>,
    predicate: (a: AccountMeta | undefined) => boolean
  ) => sumWhere(balances, meta, predicate);

  // Debit-positive balances; liabilities, capital and income are credits.
  const currentAssets = sum(asOf, isCurrentAsset);
  const currentLiabilities = -sum(asOf, isCurrentLiability);
  const stock = sum(asOf, isStock);
  const receivables = sum(asOf, (a) => a?.accountType === 'Receivable');
  const payables = -sum(asOf, (a) => a?.accountType === 'Payable');
  const loans = -sum(asOf, isLoan);

  const allTimeProfit = -sum(
    asOf,
    (a) => a?.rootType === 'Income' || a?.rootType === 'Expense'
  );
  const capital = round(-sum(asOf, isCapital) + allTimeProfit);

  const sales = -sum(period, isDirectIncome);
  const totalIncome = -sum(period, (a) => a?.rootType === 'Income');
  const directExpenses = sum(period, isDirectExpense);
  const totalExpenses = sum(period, (a) => a?.rootType === 'Expense');
  const purchases = sum(
    period,
    (a) => isDirectExpense(a) || a?.accountType === 'Stock'
  );
  const grossProfit = round(sales - directExpenses);
  const netProfit = round(totalIncome - totalExpenses);

  const days =
    DateTime.fromISO(end).diff(DateTime.fromISO(options.fromDate), 'days')
      .days || 1;
  const cogs = sum(period, (a) => a?.accountType === 'Cost of Goods Sold');

  return {
    currentAssets,
    currentLiabilities,
    workingCapital: round(currentAssets - currentLiabilities),
    stock,
    receivables,
    payables,
    loans,
    capital,
    sales,
    purchases,
    grossProfit,
    netProfit,
    totalIncome,
    currentRatio: ratio(currentAssets, currentLiabilities),
    quickRatio: ratio(currentAssets - stock, currentLiabilities),
    debtEquity: ratio(loans, capital),
    grossProfitPercent: sales ? round((grossProfit / sales) * 100) : null,
    netProfitPercent: totalIncome
      ? round((netProfit / totalIncome) * 100)
      : null,
    returnOnInvestment: capital ? round((netProfit / capital) * 100) : null,
    receivableDays: sales ? round((receivables / sales) * days, 0) : null,
    payableDays:
      directExpenses > 0 ? round((payables / directExpenses) * days, 0) : null,
    inventoryTurnover: stock > 0 && cogs > 0 ? ratio(cogs, stock) : null,
  };
}

export class RatioAnalysis extends Report {
  static get title(): string {
    return t`Ratio Analysis`;
  }

  static reportName = 'ratio-analysis';

  fromDate?: string;
  toDate?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    fyo.doc.observer.on('sync:AccountingLedgerEntry', () => {
      this.shouldRefresh = true;
    });
  }

  setDefaultFilters() {
    const today = DateTime.now();
    const fyStartYear = today.month >= 4 ? today.year : today.year - 1;
    this.fromDate ??= DateTime.local(fyStartYear, 4, 1).toISODate();
    this.toDate ??= today.toISODate();
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'fromDate',
        label: t`From Date`,
        placeholder: t`From Date`,
        required: true,
      },
      {
        fieldtype: 'Date',
        fieldname: 'toDate',
        label: t`To Date`,
        placeholder: t`To Date`,
        required: true,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    return [
      { fieldname: 'name', label: t`Ratio`, fieldtype: 'Data', width: 2 },
      {
        fieldname: 'value',
        label: t`Value`,
        fieldtype: 'Data',
        width: 1,
        align: 'right',
      },
      {
        fieldname: 'meaning',
        label: t`What it tells you`,
        fieldtype: 'Data',
        width: 4,
      },
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const r = await getRatios(this.fyo, {
        fromDate: this.fromDate!,
        toDate: this.toDate!,
      });
      const money = (v: number) =>
        this.fyo.format(this.fyo.pesa(v), 'Currency');
      const times = (v: number | null) => (v === null ? '-' : `${v} : 1`);
      const pct = (v: number | null) => (v === null ? '-' : `${v}%`);
      const days = (v: number | null) => (v === null ? '-' : t`${v} days`);

      this.reportData = [
        this.heading(t`Principal Groups`),
        this.row(
          t`Working Capital`,
          money(r.workingCapital),
          t`Current assets minus current liabilities.`
        ),
        this.row(t`Current Assets`, money(r.currentAssets), ''),
        this.row(t`Current Liabilities`, money(r.currentLiabilities), ''),
        this.row(t`Stock in Hand`, money(r.stock), ''),
        this.row(t`Sundry Debtors`, money(r.receivables), ''),
        this.row(t`Sundry Creditors`, money(r.payables), ''),
        this.row(t`Loans`, money(r.loans), ''),
        this.row(t`Capital and Reserves (incl. profit)`, money(r.capital), ''),
        this.row(t`Sales`, money(r.sales), t`Direct income for the period.`),
        this.row(t`Gross Profit`, money(r.grossProfit), ''),
        this.row(t`Net Profit`, money(r.netProfit), ''),
        this.heading(t`Key Ratios`),
        this.row(
          t`Current Ratio`,
          times(r.currentRatio),
          t`Above 1 means current assets cover current liabilities.`
        ),
        this.row(
          t`Quick Ratio`,
          times(r.quickRatio),
          t`Like the current ratio, without stock.`
        ),
        this.row(
          t`Debt / Equity`,
          times(r.debtEquity),
          t`Loans for every rupee of capital.`
        ),
        this.row(
          t`Gross Profit %`,
          pct(r.grossProfitPercent),
          t`Gross profit as a share of sales.`
        ),
        this.row(
          t`Net Profit %`,
          pct(r.netProfitPercent),
          t`Net profit as a share of all income.`
        ),
        this.row(
          t`Return on Investment %`,
          pct(r.returnOnInvestment),
          t`Net profit on capital and reserves.`
        ),
        this.row(
          t`Receivable Turnover`,
          days(r.receivableDays),
          t`Average days customers take to pay.`
        ),
        this.row(
          t`Payable Turnover`,
          days(r.payableDays),
          t`Average days taken to pay suppliers.`
        ),
        this.row(
          t`Inventory Turnover`,
          r.inventoryTurnover === null ? '-' : `${r.inventoryTurnover}`,
          t`Times stock was sold and replaced.`
        ),
      ];
    } finally {
      this.loading = false;
    }
  }

  heading(label: string): ReportRow {
    return {
      cells: [
        { value: label, rawValue: label, bold: true, width: 2 },
        { value: '', rawValue: '', width: 1 },
        { value: '', rawValue: '', width: 4 },
      ],
    };
  }

  row(name: string, value: string, meaning: string): ReportRow {
    const cells: ReportCell[] = [
      { value: name, rawValue: name, width: 2, indent: 1 },
      { value, rawValue: value, width: 1, align: 'right' },
      { value: meaning, rawValue: meaning, width: 4 },
    ];
    return { cells };
  }
}
