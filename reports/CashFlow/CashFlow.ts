import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import {
  AccountMeta,
  CashFlowSection,
  dayAfter,
  getAccountMeta,
  getCashFlowSection,
  getNetBalances,
  isCashAccount,
  sumWhere,
} from 'reports/financials';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { localDay } from 'utils/localDay';

export type CashFlowLine = { account: string; amount: number };

export type CashFlowData = {
  opening: number;
  closing: number;
  sections: Record<CashFlowSection, CashFlowLine[]>;
  totals: Record<CashFlowSection, number>;
  netChange: number;
};

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Direct-method cash flow: every voucher that moves cash or bank is traced
 * to its other accounts. Money in when the other account is credited, out
 * when it is debited. Transfers between cash and bank net to zero and are
 * left out.
 */
export async function getCashFlow(
  fyo: Fyo,
  options: { fromDate: string; toDate: string }
): Promise<CashFlowData> {
  const meta = await getAccountMeta(fyo);
  const end = dayAfter(options.toDate);
  // Ledger ranges must not overlap: closing = opening + the period.
  const [before, during] = await getNetBalances(fyo, [
    { fromDate: '0001-01-01', toDate: options.fromDate },
    { fromDate: options.fromDate, toDate: end },
  ]);
  const opening = sumWhere(before, meta, isCashAccount);
  const closing = round(opening + sumWhere(during, meta, isCashAccount));

  const entries = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: [
      'account',
      'debit',
      'credit',
      'referenceType',
      'referenceName',
      'date',
    ],
    filters: { reverted: false, date: ['>=', options.fromDate] },
  })) as {
    account: string;
    debit: string | number;
    credit: string | number;
    referenceType: string;
    referenceName: string;
    date: string;
  }[];

  const vouchers = new Map<string, Map<string, number>>();
  for (const entry of entries) {
    if (localDay(entry.date) >= end) {
      continue;
    }
    const key = `${entry.referenceType}\u0000${entry.referenceName}`;
    const accounts = vouchers.get(key) ?? new Map<string, number>();
    const net = fyo
      .pesa(entry.debit ?? 0)
      .sub(fyo.pesa(entry.credit ?? 0)).float;
    accounts.set(entry.account, (accounts.get(entry.account) ?? 0) + net);
    vouchers.set(key, accounts);
  }

  const flows = new Map<string, number>();
  for (const accounts of vouchers.values()) {
    let cash = 0;
    for (const [name, net] of accounts) {
      if (isCashAccount(meta.get(name))) {
        cash += net;
      }
    }
    if (Math.abs(cash) < 0.005) {
      continue;
    }

    for (const [name, net] of accounts) {
      if (isCashAccount(meta.get(name)) || Math.abs(net) < 0.005) {
        continue;
      }
      flows.set(name, (flows.get(name) ?? 0) - net);
    }
  }

  const sections: Record<CashFlowSection, CashFlowLine[]> = {
    operating: [],
    investing: [],
    financing: [],
  };
  for (const [account, amount] of flows) {
    if (Math.abs(amount) < 0.005) {
      continue;
    }
    sections[getCashFlowSection(meta.get(account))].push({
      account,
      amount: round(amount),
    });
  }

  const totals = {} as Record<CashFlowSection, number>;
  for (const key of Object.keys(sections) as CashFlowSection[]) {
    sections[key].sort((a, b) => b.amount - a.amount);
    totals[key] = round(sections[key].reduce((s, l) => s + l.amount, 0));
  }

  return {
    opening,
    closing,
    sections,
    totals,
    netChange: round(totals.operating + totals.investing + totals.financing),
  };
}

export class CashFlow extends Report {
  static get title(): string {
    return t`Cash Flow`;
  }

  static reportName = 'cash-flow';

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
      const data = await getCashFlow(this.fyo, {
        fromDate: this.fromDate!,
        toDate: this.toDate!,
      });
      const labels: Record<CashFlowSection, string> = {
        operating: t`Cash from Operating Activities`,
        investing: t`Cash from Investing Activities`,
        financing: t`Cash from Financing Activities`,
      };

      const rows: ReportRow[] = [
        this.row(t`Opening Cash and Bank Balance`, data.opening, true),
        this.row('', null),
      ];
      for (const key of ['operating', 'investing', 'financing'] as const) {
        rows.push(this.row(labels[key], null, true));
        for (const line of data.sections[key]) {
          rows.push(this.row(line.account, line.amount, false, 1));
        }
        rows.push(this.row(t`Net ${labels[key]}`, data.totals[key], true));
        rows.push(this.row('', null));
      }
      rows.push(this.row(t`Net Change in Cash`, data.netChange, true));
      rows.push(this.row(t`Closing Cash and Bank Balance`, data.closing, true));
      this.reportData = rows;
    } finally {
      this.loading = false;
    }
  }

  row(
    particulars: string,
    amount: number | null,
    bold = false,
    indent = 0
  ): ReportRow {
    const cells: ReportCell[] = [
      { value: particulars, rawValue: particulars, bold, indent, width: 3 },
      {
        value:
          amount === null
            ? ''
            : this.fyo.format(this.fyo.pesa(amount), 'Currency'),
        rawValue: amount ?? '',
        bold,
        align: 'right',
        width: 1.5,
        color: amount !== null && amount < 0 ? 'red' : undefined,
      },
    ];
    return { cells };
  }
}
