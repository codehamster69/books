import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';
import type { BankBookEntry } from './types';

const scale = DEFAULT_MONEY_SCALE;

interface StatementRow {
  date: string;
  description: string;
  reference: string;
  amount: string;
  balance: string | null;
  matchedName: string | null;
}

export interface BankReconciliationSummary {
  bookBalance: string;
  unclearedDeposits: BankBookEntry[];
  unclearedPayments: BankBookEntry[];
  expectedBankBalance: string;
  /** Last balance printed on an imported statement on or before the date */
  statementBalance?: string;
  statementBalanceDate?: string;
  /** Statement lines on or before the date that match nothing in the books */
  unmatchedLines: StatementRow[];
}

function sum(values: string[]) {
  return values.reduce(
    (total, value) => total + unitsFromDecimal(value, scale),
    0n
  );
}

/**
 * Bank reconciliation statement: starts from the balance in the books and
 * adjusts for vouchers the bank had not cleared by the date, which gives the
 * balance the bank should show. Clearing comes from matched statement lines.
 */
export async function getBankReconciliation(
  fyo: Fyo,
  account: string,
  asOfDate: string
): Promise<BankReconciliationSummary> {
  const entries = await fyo.db.getBankBookEntries({
    account,
    toDate: asOfDate,
  });
  const uncleared = entries.filter(
    ({ clearedOn }) => !clearedOn || clearedOn > asOfDate
  );
  const unclearedDeposits = uncleared.filter(
    ({ amount }) => !amount.startsWith('-')
  );
  const unclearedPayments = uncleared.filter(({ amount }) =>
    amount.startsWith('-')
  );

  const bookBalance = sum(entries.map(({ amount }) => amount));
  const expected = bookBalance - sum(uncleared.map(({ amount }) => amount));

  const statements = await fyo.db.getAllRaw(ModelNameEnum.BankStatement, {
    fields: ['name'],
    filters: { account },
  });
  const lines = statements.length
    ? ((await fyo.db.getAllRaw(ModelNameEnum.BankStatementLine, {
        fields: [
          'date',
          'description',
          'reference',
          'amount',
          'balance',
          'matchedName',
          'idx',
        ],
        filters: {
          parent: ['in', statements.map(({ name }) => name as string)],
          date: ['<=', asOfDate],
        },
        orderBy: ['date', 'idx'],
        order: 'asc',
      })) as unknown as StatementRow[])
    : [];

  const withBalance = lines.filter(
    ({ balance }) => balance !== null && balance !== ''
  );
  const last = withBalance[withBalance.length - 1];

  return {
    bookBalance: unitsToDecimal(bookBalance, scale),
    unclearedDeposits,
    unclearedPayments,
    expectedBankBalance: unitsToDecimal(expected, scale),
    statementBalance: last?.balance ?? undefined,
    statementBalanceDate: last?.date,
    unmatchedLines: lines.filter(({ matchedName }) => !matchedName),
  };
}

export class BankReconciliation extends Report {
  static get title(): string {
    return t`Bank Reconciliation`;
  }

  static reportName = 'bank-reconciliation';

  account?: string;
  asOfDate?: string;
  loading = false;
  private request = 0;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.Payment,
      ModelNameEnum.JournalEntry,
      ModelNameEnum.BankStatement,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
      fyo.doc.observer.on(`delete:${name}`, refresh);
    }
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Link',
        fieldname: 'account',
        target: 'Account',
        label: t`Bank Account`,
        placeholder: t`Bank Account`,
        required: true,
      },
      {
        fieldtype: 'Date',
        fieldname: 'asOfDate',
        label: t`As of Date`,
        placeholder: t`As of Date`,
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
        width: 3,
      },
      {
        fieldname: 'reference',
        label: t`Reference`,
        fieldtype: 'Data',
        width: 1,
      },
      {
        fieldname: 'amount',
        label: t`Amount`,
        fieldtype: 'Currency',
        width: 1.25,
        align: 'right',
      },
    ];
  }

  async setDefaultFilters() {
    this.asOfDate ??= DateTime.now().toISODate();
    if (!this.account) {
      const [bank] = await this.fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['name'],
        filters: { accountType: 'Bank', isGroup: false },
        limit: 1,
      });
      this.account = bank?.name as string | undefined;
    }
  }

  async setReportData() {
    await this.setDefaultFilters();
    const request = ++this.request;
    this.shouldRefresh = false;
    if (!this.account || !this.asOfDate) {
      this.reportData = [];
      return;
    }

    this.loading = true;
    try {
      const summary = await getBankReconciliation(
        this.fyo,
        this.account,
        this.asOfDate
      );
      if (request === this.request) {
        this.reportData = this.getRows(summary);
      }
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  getRows(summary: BankReconciliationSummary): ReportRow[] {
    const rows: ReportRow[] = [
      this.total(t`Balance as per books`, summary.bookBalance),
    ];

    const section = (
      title: string,
      entries: BankBookEntry[],
      sign: 1n | -1n
    ) => {
      if (!entries.length) {
        return;
      }
      rows.push(this.heading(title));
      for (const entry of entries) {
        rows.push(
          this.row(
            entry.date,
            `${entry.referenceName}${entry.party ? ` · ${entry.party}` : ''}`,
            entry.reference,
            unitsToDecimal(sign * unitsFromDecimal(entry.amount, scale), scale)
          )
        );
      }
    };

    section(
      t`Less: deposits not yet credited by the bank`,
      summary.unclearedDeposits,
      -1n
    );
    section(
      t`Add: payments not yet debited by the bank`,
      summary.unclearedPayments,
      -1n
    );
    rows.push(
      this.total(t`Balance expected as per bank`, summary.expectedBankBalance)
    );

    if (summary.statementBalance !== undefined) {
      rows.push(
        this.total(
          t`Balance as per bank statement (${summary.statementBalanceDate!})`,
          summary.statementBalance
        )
      );
      const difference =
        unitsFromDecimal(summary.statementBalance, scale) -
        unitsFromDecimal(summary.expectedBankBalance, scale);
      rows.push(this.total(t`Difference`, unitsToDecimal(difference, scale)));
    }

    if (summary.unmatchedLines.length) {
      rows.push(this.heading(t`In the bank statement but not in the books`));
      for (const line of summary.unmatchedLines) {
        rows.push(
          this.row(line.date, line.description, line.reference, line.amount)
        );
      }
    }

    return rows;
  }

  cell(
    value: string,
    rawValue: ReportCell['rawValue'],
    extra: Partial<ReportCell> = {}
  ): ReportCell {
    return { value, rawValue, align: 'left', width: 1, ...extra } as ReportCell;
  }

  money(amount: string, bold = false): ReportCell {
    return this.cell(
      this.fyo.format(this.fyo.pesa(amount), 'Currency'),
      amount,
      {
        align: 'right',
        width: 1.25,
        bold,
      }
    );
  }

  row(
    date: string,
    particulars: string,
    reference: string,
    amount: string
  ): ReportRow {
    return {
      cells: [
        this.cell(this.fyo.format(date, 'Date'), date),
        this.cell(particulars, particulars, { width: 3 }),
        this.cell(reference, reference),
        this.money(amount),
      ],
    };
  }

  heading(title: string): ReportRow {
    return {
      cells: [
        this.cell('', ''),
        this.cell(title, title, { width: 3, bold: true }),
        this.cell('', ''),
        this.cell('', '', { align: 'right', width: 1.25 }),
      ],
    };
  }

  total(title: string, amount: string): ReportRow {
    return {
      cells: [
        this.cell('', ''),
        this.cell(title, title, { width: 3, bold: true }),
        this.cell('', ''),
        this.money(amount, true),
      ],
    };
  }
}
