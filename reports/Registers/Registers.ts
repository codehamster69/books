import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

type RegisterType = ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice;

export type RegisterRow = {
  date: string;
  name: string;
  party: string;
  isReturn: boolean;
  netTotal: number;
  taxes: Record<string, number>;
  grandTotal: number;
};

export type RegisterData = { rows: RegisterRow[]; taxAccounts: string[] };

function localDay(value: string | Date): string {
  const d = typeof value === 'string' ? new Date(value) : value;
  return DateTime.fromJSDate(d).toISODate() ?? '';
}

/**
 * Invoice-wise register, one column per tax account (as Tally's sales and
 * purchase registers show ledger-wise columns). Cancelled bills are left
 * out; returns (credit and debit notes) are shown as negative amounts.
 */
export async function getRegister(
  fyo: Fyo,
  schemaName: RegisterType,
  options: { fromDate: string; toDate: string; party?: string }
): Promise<RegisterData> {
  const filters: Record<string, unknown> = {
    submitted: true,
    cancelled: false,
  };
  if (options.party) {
    filters.party = options.party;
  }

  const invoices = (await fyo.db.getAllRaw(schemaName, {
    fields: [
      'name',
      'date',
      'party',
      'netTotal',
      'baseGrandTotal',
      'exchangeRate',
      'returnAgainst',
    ],
    filters: filters as never,
    orderBy: 'date',
    order: 'asc',
  })) as {
    name: string;
    date: string;
    party: string;
    netTotal: string | number | null;
    baseGrandTotal: string | number | null;
    exchangeRate: number | null;
    returnAgainst: string | null;
  }[];

  const inRange = invoices.filter((inv) => {
    const day = localDay(inv.date);
    return day >= options.fromDate && day <= options.toDate;
  });
  if (!inRange.length) {
    return { rows: [], taxAccounts: [] };
  }

  const taxRows = (await fyo.db.getAllRaw(ModelNameEnum.TaxSummary, {
    fields: ['parent', 'account', 'amount'],
    filters: {
      parent: ['in', inRange.map((inv) => inv.name)],
      parentSchemaName: schemaName,
    },
  })) as { parent: string; account: string; amount: string | number }[];

  const taxesByInvoice = new Map<string, Record<string, number>>();
  const taxAccounts = new Set<string>();
  for (const row of taxRows) {
    const taxes = taxesByInvoice.get(row.parent) ?? {};
    taxes[row.account] = fyo
      .pesa(taxes[row.account] ?? 0)
      .add(fyo.pesa(row.amount ?? 0)).float;
    taxesByInvoice.set(row.parent, taxes);
    taxAccounts.add(row.account);
  }

  const rows = inRange.map((inv): RegisterRow => {
    const isReturn = !!inv.returnAgainst;
    const sign = (value: number) =>
      isReturn ? -Math.abs(value) : Math.abs(value);
    const rate = inv.exchangeRate || 1;
    const taxes = taxesByInvoice.get(inv.name) ?? {};
    const signedTaxes: Record<string, number> = {};
    for (const [account, amount] of Object.entries(taxes)) {
      signedTaxes[account] = sign(amount * rate);
    }

    return {
      date: localDay(inv.date),
      name: inv.name,
      party: inv.party,
      isReturn,
      netTotal: sign(fyo.pesa(inv.netTotal ?? 0).float * rate),
      taxes: signedTaxes,
      grandTotal: sign(fyo.pesa(inv.baseGrandTotal ?? 0).float),
    };
  });

  return { rows, taxAccounts: [...taxAccounts].sort() };
}

abstract class Register extends Report {
  abstract readonly registerType: RegisterType;
  fromDate?: string;
  toDate?: string;
  party?: string;
  loading = false;
  taxAccounts: string[] = [];

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
    ]) {
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    const today = DateTime.now();
    this.toDate ??= today.toISODate();
    this.fromDate ??= today.startOf('month').toISODate();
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
      {
        fieldtype: 'Link',
        fieldname: 'party',
        target: 'Party',
        label: t`Party`,
        placeholder: t`Party`,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    const money = (fieldname: string, label: string): ColumnField => ({
      fieldname,
      label,
      fieldtype: 'Currency',
      width: 1.2,
      align: 'right',
    });

    return [
      {
        fieldname: 'date',
        label: t`Date`,
        fieldtype: 'Date',
        width: 1,
        align: 'left',
      },
      {
        fieldname: 'name',
        label: t`Bill`,
        fieldtype: 'Data',
        width: 1.3,
        align: 'left',
      },
      {
        fieldname: 'party',
        label: t`Party`,
        fieldtype: 'Data',
        width: 1.5,
        align: 'left',
      },
      money('netTotal', t`Taxable Value`),
      ...this.taxAccounts.map((account) => money(`tax:${account}`, account)),
      money('grandTotal', t`Total`),
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const { rows, taxAccounts } = await getRegister(
        this.fyo,
        this.registerType,
        { fromDate: this.fromDate!, toDate: this.toDate!, party: this.party }
      );
      this.taxAccounts = taxAccounts;
      // One column per tax, known only once the bills are read
      this.columns = this.getColumns();
      this.reportData = rows.map((row) => this.getReportRow(row));
      if (rows.length) {
        this.reportData.push(this.getTotalRow(rows));
      }
    } finally {
      this.loading = false;
    }
  }

  getCells(row: RegisterRow, bold: boolean): ReportCell[] {
    const money = (value: number): ReportCell => ({
      value: this.fyo.format(this.fyo.pesa(value), 'Currency'),
      rawValue: value,
      align: 'right',
      width: 1.2,
      bold,
    });
    const text = (value: string, width: number): ReportCell => ({
      value,
      rawValue: value,
      align: 'left',
      width,
      bold,
    });

    return [
      text(row.date ? this.fyo.format(new Date(row.date), 'Date') : '', 1),
      text(row.isReturn ? `${row.name} (${t`Return`})` : row.name, 1.3),
      text(row.party, 1.5),
      money(row.netTotal),
      ...this.taxAccounts.map((account) => money(row.taxes[account] ?? 0)),
      money(row.grandTotal),
    ];
  }

  getReportRow(row: RegisterRow): ReportRow {
    return { cells: this.getCells(row, false) };
  }

  getTotalRow(rows: RegisterRow[]): ReportRow {
    const sum = (pick: (row: RegisterRow) => number) =>
      rows.reduce((acc, row) => acc.add(pick(row)), this.fyo.pesa(0)).float;
    const taxes: Record<string, number> = {};
    for (const account of this.taxAccounts) {
      taxes[account] = sum((row) => row.taxes[account] ?? 0);
    }

    return {
      cells: this.getCells(
        {
          date: '',
          name: '',
          party: t`Total (${rows.length} bills)`,
          isReturn: false,
          netTotal: sum((row) => row.netTotal),
          taxes,
          grandTotal: sum((row) => row.grandTotal),
        },
        true
      ),
    };
  }
}

export class SalesRegister extends Register {
  static get title(): string {
    return t`Sales Register`;
  }

  static reportName = 'sales-register';
  readonly registerType = ModelNameEnum.SalesInvoice;
}

export class PurchaseRegister extends Register {
  static get title(): string {
    return t`Purchase Register`;
  }

  static reportName = 'purchase-register';
  readonly registerType = ModelNameEnum.PurchaseInvoice;
}
