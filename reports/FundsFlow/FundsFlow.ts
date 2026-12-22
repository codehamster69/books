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
  isFixedAsset,
  isLoan,
} from 'reports/financials';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

/** A balance sheet group: balances on its natural side (assets as debit). */
export type FundsFlowLine = {
  group: string;
  opening: number;
  closing: number;
  /** Funds it brought in (source) or used (application), always positive. */
  amount: number;
};

export type WorkingCapitalLine = {
  group: string;
  isAsset: boolean;
  opening: number;
  closing: number;
  /** Change in working capital: up for assets rising or liabilities falling. */
  change: number;
};

export type FundsFlow = {
  netProfit: number;
  sources: FundsFlowLine[];
  applications: FundsFlowLine[];
  workingCapital: WorkingCapitalLine[];
  openingWorkingCapital: number;
  closingWorkingCapital: number;
  /** Closing minus opening working capital. */
  workingCapitalChange: number;
  totalSources: number;
  totalApplications: number;
};

// "|| 0" turns -0 into 0, which would print as a negative zero.
const round = (value: number) => Math.round(value * 100) / 100 || 0;

/** The group just below `parent` on the way to the account, or the account. */
function childOf(account: AccountMeta, parent: string): string | undefined {
  const index = account.ancestors.indexOf(parent);
  if (index === -1) {
    return undefined;
  }
  return index === 0 ? account.name : account.ancestors[index - 1];
}

function longTermGroup(account: AccountMeta): string {
  if (isLoan(account)) {
    return 'Loans (Liabilities)';
  }
  if (isCapital(account)) {
    return 'Capital Account';
  }
  if (isFixedAsset(account)) {
    return account.ancestors.includes('Investments')
      ? 'Investments'
      : 'Fixed Assets';
  }
  // Below the root ("Application of Funds", "Source of Funds").
  return account.ancestors.at(-2) ?? account.name;
}

function workingCapitalGroup(account: AccountMeta, isAsset: boolean): string {
  return (
    childOf(account, isAsset ? 'Current Assets' : 'Current Liabilities') ??
    (account.accountType || account.name)
  );
}

/**
 * Funds Flow as in Tally: where long-term funds came from (profit, new
 * capital or loans, assets sold) and went to (losses, assets bought, loans
 * repaid), with the difference shown as the change in working capital.
 * Sources always equal applications plus the increase in working capital.
 */
export async function getFundsFlow(
  fyo: Fyo,
  options: { fromDate: string; toDate: string }
): Promise<FundsFlow> {
  const meta = await getAccountMeta(fyo);
  const [before, period] = await getNetBalances(fyo, [
    { fromDate: '0001-01-01', toDate: options.fromDate },
    { fromDate: options.fromDate, toDate: dayAfter(options.toDate) },
  ]);

  let netProfit = 0;
  const longTerm = new Map<
    string,
    { isAsset: boolean; opening: number; closing: number }
  >();
  const working = new Map<
    string,
    { isAsset: boolean; opening: number; closing: number }
  >();

  for (const name of new Set([...before.keys(), ...period.keys()])) {
    const account = meta.get(name);
    if (!account) {
      continue;
    }
    const opening = before.get(name) ?? 0;
    const closing = opening + (period.get(name) ?? 0);

    if (account.rootType === 'Income' || account.rootType === 'Expense') {
      // Only the period's result moves funds; earlier profit sits in both
      // the opening and closing balances.
      netProfit -= period.get(name) ?? 0;
      continue;
    }

    const isAsset = account.rootType === 'Asset';
    // Natural side: assets as debits, liabilities and capital as credits.
    const sign = isAsset ? 1 : -1;
    if (isCurrentAsset(account) || isCurrentLiability(account)) {
      const group = workingCapitalGroup(account, isAsset);
      const line = working.get(group) ?? { isAsset, opening: 0, closing: 0 };
      line.opening += sign * opening;
      line.closing += sign * closing;
      working.set(group, line);
      continue;
    }

    const group = longTermGroup(account);
    const line = longTerm.get(group) ?? { isAsset, opening: 0, closing: 0 };
    // Long-term lines keep debit-positive figures until classified.
    line.opening += opening;
    line.closing += closing;
    longTerm.set(group, line);
  }

  const sources: FundsFlowLine[] = [];
  const applications: FundsFlowLine[] = [];
  for (const [group, { isAsset, opening, closing }] of longTerm) {
    const change = round(closing - opening);
    if (!change) {
      continue;
    }
    // More debit (asset bought, loan repaid) uses funds; more credit
    // (capital or loan raised, asset sold or depreciated) brings them.
    const natural = isAsset ? 1 : -1;
    const line = {
      group,
      opening: round(natural * opening),
      closing: round(natural * closing),
      amount: Math.abs(change),
    };
    (change > 0 ? applications : sources).push(line);
  }

  const workingCapital: WorkingCapitalLine[] = [...working.entries()]
    .map(([group, line]) => ({
      group,
      isAsset: line.isAsset,
      opening: round(line.opening),
      closing: round(line.closing),
      change: round((line.closing - line.opening) * (line.isAsset ? 1 : -1)),
    }))
    .filter((line) => line.opening || line.closing);
  workingCapital.sort((a, b) => Number(b.isAsset) - Number(a.isAsset));

  const net = (key: 'opening' | 'closing') =>
    round(
      workingCapital.reduce(
        (sum, line) => sum + (line.isAsset ? line[key] : -line[key]),
        0
      )
    );
  const openingWorkingCapital = net('opening');
  const closingWorkingCapital = net('closing');
  const workingCapitalChange = round(
    closingWorkingCapital - openingWorkingCapital
  );

  netProfit = round(netProfit);
  const sum = (lines: FundsFlowLine[]) =>
    round(lines.reduce((total, line) => total + line.amount, 0));
  const totalSources = round(sum(sources) + Math.max(netProfit, 0));
  const totalApplications = round(sum(applications) + Math.max(-netProfit, 0));

  return {
    netProfit,
    sources,
    applications,
    workingCapital,
    openingWorkingCapital,
    closingWorkingCapital,
    workingCapitalChange,
    totalSources,
    totalApplications,
  };
}

export class FundsFlowReport extends Report {
  static get title(): string {
    return t`Funds Flow`;
  }

  static reportName = 'funds-flow';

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
      {
        fieldname: 'particulars',
        label: t`Particulars`,
        fieldtype: 'Data',
        width: 3,
      },
      {
        fieldname: 'opening',
        label: t`Opening`,
        fieldtype: 'Currency',
        width: 1.5,
        align: 'right',
      },
      {
        fieldname: 'closing',
        label: t`Closing`,
        fieldtype: 'Currency',
        width: 1.5,
        align: 'right',
      },
      {
        fieldname: 'amount',
        label: t`Amount`,
        fieldtype: 'Currency',
        width: 1.5,
        align: 'right',
      },
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const data = await getFundsFlow(this.fyo, {
        fromDate: this.fromDate!,
        toDate: this.toDate!,
      });
      const rows: ReportRow[] = [];
      const increase = data.workingCapitalChange;

      rows.push(this.row(t`Sources of Funds`, null, null, null, true));
      if (data.netProfit > 0) {
        rows.push(
          this.row(t`Net Profit`, null, null, data.netProfit, false, 1)
        );
      }
      for (const line of data.sources) {
        rows.push(
          this.row(
            line.group,
            line.opening,
            line.closing,
            line.amount,
            false,
            1
          )
        );
      }
      if (increase < 0) {
        rows.push(
          this.row(
            t`Decrease in Working Capital`,
            null,
            null,
            -increase,
            false,
            1
          )
        );
      }
      rows.push(
        this.row(
          t`Total`,
          null,
          null,
          round(data.totalSources + Math.max(-increase, 0)),
          true
        )
      );
      rows.push(this.row('', null, null, null));

      rows.push(this.row(t`Application of Funds`, null, null, null, true));
      if (data.netProfit < 0) {
        rows.push(this.row(t`Net Loss`, null, null, -data.netProfit, false, 1));
      }
      for (const line of data.applications) {
        rows.push(
          this.row(
            line.group,
            line.opening,
            line.closing,
            line.amount,
            false,
            1
          )
        );
      }
      if (increase > 0) {
        rows.push(
          this.row(
            t`Increase in Working Capital`,
            null,
            null,
            increase,
            false,
            1
          )
        );
      }
      rows.push(
        this.row(
          t`Total`,
          null,
          null,
          round(data.totalApplications + Math.max(increase, 0)),
          true
        )
      );
      rows.push(this.row('', null, null, null));

      rows.push(this.row(t`Working Capital Changes`, null, null, null, true));
      for (const line of data.workingCapital) {
        rows.push(
          this.row(
            line.group,
            line.opening,
            line.closing,
            line.change,
            false,
            1
          )
        );
      }
      rows.push(
        this.row(
          t`Working Capital`,
          data.openingWorkingCapital,
          data.closingWorkingCapital,
          increase,
          true
        )
      );
      this.reportData = rows;
    } finally {
      this.loading = false;
    }
  }

  row(
    particulars: string,
    opening: number | null,
    closing: number | null,
    amount: number | null,
    bold = false,
    indent = 0
  ): ReportRow {
    const money = (value: number | null): ReportCell => ({
      value:
        value === null ? '' : this.fyo.format(this.fyo.pesa(value), 'Currency'),
      rawValue: value ?? '',
      bold,
      align: 'right',
      width: 1.5,
      color: value !== null && value < 0 ? 'red' : undefined,
    });
    return {
      cells: [
        { value: particulars, rawValue: particulars, bold, indent, width: 3 },
        money(opening),
        money(closing),
        money(amount),
      ],
    };
  }
}
