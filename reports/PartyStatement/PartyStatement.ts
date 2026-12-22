import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

export type StatementLine = {
  date: string;
  particulars: string;
  voucherType: string;
  voucherNo: string;
  debit: number;
  credit: number;
  balance: number;
};

export type PartyStatementData = {
  opening: number;
  lines: StatementLine[];
  closing: number;
  totalDebit: number;
  totalCredit: number;
};

function localDay(value: string | Date): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  return DateTime.fromJSDate(d).toISODate() ?? '';
}

/**
 * Statement of account for one party: entries on its receivable and payable
 * accounts, with opening, running and closing balance (debit positive).
 * Cancelled vouchers and their reversals are left out; together they net to
 * zero, so balances are unaffected.
 */
export async function getPartyStatement(
  fyo: Fyo,
  options: { party: string; fromDate: string; toDate: string }
): Promise<PartyStatementData> {
  const accounts = (await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: ['name'],
    filters: { accountType: ['in', ['Receivable', 'Payable']] },
  })) as { name: string }[];

  const entries = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: [
      'date',
      'debit',
      'credit',
      'referenceType',
      'referenceName',
      'reverted',
      'reverts',
    ],
    filters: {
      party: options.party,
      account: ['in', accounts.map((a) => a.name)],
    },
    orderBy: 'date',
    order: 'asc',
  })) as {
    date: string;
    debit: string | number | null;
    credit: string | number | null;
    referenceType: string;
    referenceName: string;
    reverted: number | boolean | null;
    reverts: string | null;
  }[];

  let opening = fyo.pesa(0);
  let balance = fyo.pesa(0);
  let totalDebit = fyo.pesa(0);
  let totalCredit = fyo.pesa(0);
  const lines: StatementLine[] = [];
  for (const entry of entries) {
    if (entry.reverted || entry.reverts) {
      continue;
    }

    const day = localDay(entry.date);
    if (day > options.toDate) {
      continue;
    }

    const debit = fyo.pesa(entry.debit ?? 0);
    const credit = fyo.pesa(entry.credit ?? 0);
    if (day < options.fromDate) {
      opening = opening.add(debit).sub(credit);
      continue;
    }

    if (!lines.length) {
      balance = opening;
    }
    balance = balance.add(debit).sub(credit);
    totalDebit = totalDebit.add(debit);
    totalCredit = totalCredit.add(credit);
    const label =
      fyo.schemaMap[entry.referenceType]?.label ?? entry.referenceType;
    lines.push({
      date: day,
      particulars: label,
      voucherType: entry.referenceType,
      voucherNo: entry.referenceName,
      debit: debit.float,
      credit: credit.float,
      balance: balance.float,
    });
  }

  const closing = opening.add(totalDebit).sub(totalCredit);
  return {
    opening: opening.float,
    lines,
    closing: closing.float,
    totalDebit: totalDebit.float,
    totalCredit: totalCredit.float,
  };
}

export class PartyStatement extends Report {
  static get title(): string {
    return t`Party Statement`;
  }

  static reportName = 'party-statement';

  party?: string;
  fromDate?: string;
  toDate?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Payment,
      ModelNameEnum.JournalEntry,
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    const today = DateTime.now();
    this.toDate ??= today.toISODate();
    // Indian financial year: April to March.
    const fyStartYear = today.month >= 4 ? today.year : today.year - 1;
    this.fromDate ??= DateTime.local(fyStartYear, 4, 1).toISODate();
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Link',
        fieldname: 'party',
        target: 'Party',
        label: t`Party`,
        placeholder: t`Party`,
        required: true,
      },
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
      { fieldname: 'date', label: t`Date`, fieldtype: 'Date', width: 1 },
      {
        fieldname: 'particulars',
        label: t`Particulars`,
        fieldtype: 'Data',
        width: 1.5,
      },
      {
        fieldname: 'voucherNo',
        label: t`Voucher No.`,
        fieldtype: 'Data',
        width: 1.2,
      },
      {
        fieldname: 'debit',
        label: t`Debit`,
        fieldtype: 'Currency',
        width: 1.2,
        align: 'right',
      },
      {
        fieldname: 'credit',
        label: t`Credit`,
        fieldtype: 'Currency',
        width: 1.2,
        align: 'right',
      },
      {
        fieldname: 'balance',
        label: t`Balance`,
        fieldtype: 'Data',
        width: 1.4,
        align: 'right',
      },
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    if (!this.party) {
      this.reportData = [];
      return;
    }

    this.loading = true;
    try {
      const data = await getPartyStatement(this.fyo, {
        party: this.party,
        fromDate: this.fromDate!,
        toDate: this.toDate!,
      });
      this.reportData = [
        this.row(
          this.fromDate!,
          t`Opening Balance`,
          '',
          0,
          0,
          data.opening,
          true
        ),
        ...data.lines.map((line) =>
          this.row(
            line.date,
            line.particulars,
            line.voucherNo,
            line.debit,
            line.credit,
            line.balance,
            false
          )
        ),
        this.row(
          '',
          t`Total`,
          '',
          data.totalDebit,
          data.totalCredit,
          null,
          true
        ),
        this.row(
          this.toDate!,
          t`Closing Balance`,
          '',
          0,
          0,
          data.closing,
          true
        ),
      ];
    } finally {
      this.loading = false;
    }
  }

  /** 1,200.00 Dr / 300.00 Cr, as on a printed statement. */
  formatBalance(value: number): string {
    if (Math.abs(value) < 0.005) {
      return this.fyo.format(this.fyo.pesa(0), 'Currency');
    }
    const amount = this.fyo.format(this.fyo.pesa(Math.abs(value)), 'Currency');
    return `${amount} ${value > 0 ? t`Dr` : t`Cr`}`;
  }

  row(
    date: string,
    particulars: string,
    voucherNo: string,
    debit: number,
    credit: number,
    balance: number | null,
    bold: boolean
  ): ReportRow {
    const money = (value: number): ReportCell => ({
      value: value ? this.fyo.format(this.fyo.pesa(value), 'Currency') : '',
      rawValue: value,
      align: 'right',
      width: 1.2,
      bold,
    });

    return {
      cells: [
        {
          value: date ? this.fyo.format(new Date(date), 'Date') : '',
          rawValue: date,
          align: 'left',
          width: 1,
          bold,
        },
        {
          value: particulars,
          rawValue: particulars,
          align: 'left',
          width: 1.5,
          bold,
        },
        {
          value: voucherNo,
          rawValue: voucherNo,
          align: 'left',
          width: 1.2,
          bold,
        },
        money(debit),
        money(credit),
        {
          value: balance === null ? '' : this.formatBalance(balance),
          rawValue: balance ?? '',
          align: 'right',
          width: 1.4,
          bold,
        },
      ],
    };
  }
}
