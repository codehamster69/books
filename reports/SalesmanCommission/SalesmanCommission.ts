import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import getCommonExportActions from 'reports/commonExporter';
import { gstPeriodFilter } from 'reports/GoodsAndServiceTax/BaseGSTR';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

export type CommissionEntry = {
  salesPerson: string;
  date: string;
  invoice: string;
  /** The payment, on a receipt line */
  payment: string;
  party: string;
  netSales: number;
  received: number;
};

export type CommissionRow = {
  salesPerson: string;
  commissionOn: string;
  commissionPercent: number;
  netSales: number;
  received: number;
  commission: number;
};

export type CommissionData = {
  rows: CommissionRow[];
  entries: CommissionEntry[];
};

type Options = { fromDate: string; toDate: string; salesPerson?: string };

type RawInvoice = {
  name: string;
  date: string;
  party: string;
  salesPerson: string;
  baseGrandTotal: string;
  exchangeRate: number | null;
  roundOff: string | null;
  tcsAmount?: string | null;
  returnAgainst: string | null;
};

type SalesInvoiceValue = RawInvoice & {
  /** Value without tax, in company currency; positive for returns too */
  taxable: Money;
  total: Money;
};

function chunks<T>(list: T[]): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < list.length; i += 500) {
    result.push(list.slice(i, i + 500));
  }
  return result;
}

function localDay(value: string): string {
  return DateTime.fromJSDate(new Date(value)).toISODate();
}

/** Submitted sales invoices that carry a salesman, with their value. */
async function getInvoices(
  fyo: Fyo,
  filters: Record<string, unknown>
): Promise<SalesInvoiceValue[]> {
  const fields = [
    'name',
    'date',
    'party',
    'salesPerson',
    'baseGrandTotal',
    'exchangeRate',
    'roundOff',
    'returnAgainst',
  ];
  // TCS comes with the Indian schema.
  const hasTcs = !!fyo.schemaMap.SalesInvoice?.fields.some(
    (f) => f.fieldname === 'tcsAmount'
  );
  if (hasTcs) {
    fields.push('tcsAmount');
  }

  const invoices = (
    (await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
      fields,
      filters: { ...filters, submitted: true, cancelled: false } as never,
    })) as unknown as RawInvoice[]
  ).filter((inv) => inv.salesPerson);

  const taxes = new Map<string, Money>();
  for (const names of chunks(invoices.map((inv) => inv.name))) {
    const rows = (await fyo.db.getAllRaw(ModelNameEnum.TaxSummary, {
      fields: ['parent', 'amount'],
      filters: {
        parent: ['in', names],
        parentSchemaName: ModelNameEnum.SalesInvoice,
      },
    })) as { parent: string; amount: string }[];
    for (const { parent, amount } of rows) {
      const sum = taxes.get(parent) ?? fyo.pesa(0);
      taxes.set(parent, sum.add(fyo.pesa(amount ?? 0).abs()));
    }
  }

  return invoices.map((inv) => {
    const rate = inv.exchangeRate || 1;
    const signed = fyo.pesa(inv.baseGrandTotal ?? 0);
    const total = signed.abs();
    let roundOff = fyo.pesa(inv.roundOff ?? 0);
    if (signed.isNegative()) {
      roundOff = roundOff.neg();
    }
    const other = (taxes.get(inv.name) ?? fyo.pesa(0))
      .add(fyo.pesa(inv.tcsAmount ?? 0).abs())
      .add(roundOff);
    return { ...inv, total, taxable: total.sub(other.mul(rate)) };
  });
}

async function getSalesEntries(
  fyo: Fyo,
  options: Options
): Promise<CommissionEntry[]> {
  const filters: Record<string, unknown> = {
    date: gstPeriodFilter(options.fromDate, options.toDate),
  };
  if (options.salesPerson) {
    filters.salesPerson = options.salesPerson;
  }

  return (await getInvoices(fyo, filters)).map((inv) => ({
    salesPerson: inv.salesPerson,
    date: localDay(inv.date),
    invoice: inv.name,
    payment: '',
    party: inv.party,
    netSales: (inv.returnAgainst ? inv.taxable.neg() : inv.taxable).float,
    received: 0,
  }));
}

/**
 * Money received in the period against invoices, without the tax share. Only
 * cash and bank entries count, so TDS and write-offs are left out. A refund
 * paid against a sales return is deducted.
 */
async function getReceiptEntries(
  fyo: Fyo,
  options: Options
): Promise<CommissionEntry[]> {
  const payments = (await fyo.db.getAllRaw(ModelNameEnum.Payment, {
    fields: [
      'name',
      'date',
      'paymentType',
      'paymentMethod',
      'account',
      'paymentAccount',
      'amount',
    ],
    filters: {
      date: gstPeriodFilter(options.fromDate, options.toDate),
      submitted: true,
      cancelled: false,
    },
  })) as Record<string, string>[];

  const moneyAccounts = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['name'],
        filters: { accountType: ['in', ['Cash', 'Bank']] },
      })
    ).map((a) => a.name as string)
  );
  const received = new Map(
    payments
      .filter(
        (p) =>
          p.paymentMethod !== 'TDS' &&
          moneyAccounts.has(
            p.paymentType === 'Receive' ? p.paymentAccount : p.account
          )
      )
      .map((p) => [p.name, p])
  );

  const references: {
    parent: string;
    referenceName: string;
    amount: string;
  }[] = [];
  for (const names of chunks([...received.keys()])) {
    references.push(
      ...((await fyo.db.getAllRaw(ModelNameEnum.PaymentFor, {
        fields: ['parent', 'referenceName', 'amount'],
        filters: {
          parent: ['in', names],
          referenceType: ModelNameEnum.SalesInvoice,
        },
      })) as typeof references)
    );
  }

  const invoices = new Map<string, SalesInvoiceValue>();
  const invoiceNames = [...new Set(references.map((r) => r.referenceName))];
  for (const names of chunks(invoiceNames)) {
    for (const inv of await getInvoices(fyo, { name: ['in', names] })) {
      invoices.set(inv.name, inv);
    }
  }

  // With a write-off the invoices are settled by more than the money paid.
  const allocated = new Map<string, Money>();
  for (const { parent, amount } of references) {
    const sum = allocated.get(parent) ?? fyo.pesa(0);
    allocated.set(parent, sum.add(fyo.pesa(amount).abs()));
  }

  const entries: CommissionEntry[] = [];
  for (const { parent, referenceName, amount } of references) {
    const payment = received.get(parent)!;
    const invoice = invoices.get(referenceName);
    if (
      !invoice ||
      invoice.total.isZero() ||
      (options.salesPerson && invoice.salesPerson !== options.salesPerson)
    ) {
      continue;
    }

    const paid = fyo.pesa(payment.amount).abs().float;
    const settled = allocated.get(parent)!.float;
    const cashShare = settled > paid ? paid / settled : 1;
    const taxableShare = invoice.taxable.float / invoice.total.float;
    const value = fyo
      .pesa(amount)
      .abs()
      .mul(cashShare * taxableShare);

    entries.push({
      salesPerson: invoice.salesPerson,
      date: localDay(payment.date),
      invoice: referenceName,
      payment: parent,
      party: invoice.party,
      netSales: 0,
      received: (payment.paymentType === 'Pay' ? value.neg() : value).float,
    });
  }

  return entries;
}

export async function getSalesmanCommission(
  fyo: Fyo,
  options: Options
): Promise<CommissionData> {
  const entries = [
    ...(await getSalesEntries(fyo, options)),
    ...(await getReceiptEntries(fyo, options)),
  ].sort(
    (a, b) =>
      a.salesPerson.localeCompare(b.salesPerson) ||
      a.date.localeCompare(b.date) ||
      a.invoice.localeCompare(b.invoice)
  );

  const people = (await fyo.db.getAllRaw(ModelNameEnum.SalesPerson, {
    fields: ['name', 'commissionPercent', 'commissionOn'],
    orderBy: 'name',
    order: 'asc',
  })) as {
    name: string;
    commissionPercent: number | null;
    commissionOn: string | null;
  }[];

  const rows: CommissionRow[] = [];
  for (const person of people) {
    const own = entries.filter((e) => e.salesPerson === person.name);
    if (!own.length) {
      continue;
    }

    const sum = (key: 'netSales' | 'received') =>
      round(
        fyo,
        own.reduce((acc, e) => acc.add(e[key]), fyo.pesa(0))
      );
    const netSales = sum('netSales');
    const received = sum('received');
    const commissionOn = person.commissionOn || 'Sales';
    const commissionPercent = person.commissionPercent ?? 0;
    const base = commissionOn === 'Sales' ? netSales : received;
    rows.push({
      salesPerson: person.name,
      commissionOn,
      commissionPercent,
      netSales,
      received,
      commission: round(fyo, fyo.pesa(base).percent(commissionPercent)),
    });
  }

  return { rows, entries };
}

function round(fyo: Fyo, value: Money): number {
  return fyo.pesa(value.round(2)).float;
}

export class SalesmanCommission extends Report {
  static get title(): string {
    return t`Salesman Commission`;
  }

  static reportName = 'salesman-commission';

  fromDate?: string;
  toDate?: string;
  salesPerson?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.Payment,
      ModelNameEnum.SalesPerson,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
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
        fieldname: 'salesPerson',
        target: 'SalesPerson',
        label: t`Salesman`,
        placeholder: t`Salesman`,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    const column = (
      fieldname: string,
      label: string,
      fieldtype: 'Data' | 'Date' | 'Float' | 'Currency',
      width = 1.2
    ): ColumnField => ({
      fieldname,
      label,
      fieldtype,
      width,
      align: ['Data', 'Date'].includes(fieldtype) ? 'left' : 'right',
    });
    const amounts = [
      column('netSales', t`Net Sales (excl. GST)`, 'Currency'),
      column('received', t`Received (excl. GST)`, 'Currency'),
    ];

    if (this.salesPerson) {
      return [
        column('date', t`Date`, 'Date', 1),
        column('invoice', t`Bill`, 'Data', 1),
        column('payment', t`Payment`, 'Data', 1),
        column('party', t`Party`, 'Data', 1.5),
        ...amounts,
        column('commission', t`Commission`, 'Currency'),
      ];
    }

    return [
      column('salesPerson', t`Salesman`, 'Data', 1.5),
      ...amounts,
      column('commissionOn', t`Commission On`, 'Data', 1),
      column('commissionPercent', t`Commission %`, 'Float', 0.8),
      column('commission', t`Commission`, 'Currency'),
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const { rows, entries } = await getSalesmanCommission(this.fyo, {
        fromDate: this.fromDate!,
        toDate: this.toDate!,
        salesPerson: this.salesPerson,
      });
      // Columns differ between the summary and one salesman's bills.
      this.columns = this.getColumns();
      this.reportData = this.salesPerson
        ? this.getDetailRows(rows[0], entries)
        : this.getSummaryRows(rows);
    } finally {
      this.loading = false;
    }
  }

  getSummaryRows(rows: CommissionRow[]): ReportRow[] {
    if (!rows.length) {
      return [];
    }

    const total = (key: 'netSales' | 'received' | 'commission') =>
      rows.reduce((acc, r) => acc.add(r[key]), this.fyo.pesa(0)).float;
    const toRow = (row: CommissionRow, bold = false): ReportRow => ({
      cells: [
        this.getText(row.salesPerson, 1.5, bold),
        this.getMoney(row.netSales, bold),
        this.getMoney(row.received, bold),
        this.getText(row.commissionOn, 1, bold),
        {
          value: bold ? '' : String(row.commissionPercent),
          rawValue: bold ? '' : row.commissionPercent,
          width: 0.8,
          align: 'right',
          bold,
        },
        this.getMoney(row.commission, bold),
      ],
    });

    return [
      ...rows.map((row) => toRow(row)),
      toRow(
        {
          salesPerson: t`Total`,
          commissionOn: '',
          commissionPercent: 0,
          netSales: total('netSales'),
          received: total('received'),
          commission: total('commission'),
        },
        true
      ),
    ];
  }

  getDetailRows(
    summary: CommissionRow | undefined,
    entries: CommissionEntry[]
  ): ReportRow[] {
    if (!summary) {
      return [];
    }

    const onSales = summary.commissionOn === 'Sales';
    const toRow = (
      entry: CommissionEntry,
      commission: number,
      bold = false
    ): ReportRow => ({
      cells: [
        this.getText(
          entry.date ? this.fyo.format(new Date(entry.date), 'Date') : '',
          1,
          bold
        ),
        this.getText(entry.invoice, 1, bold),
        this.getText(entry.payment, 1, bold),
        this.getText(entry.party, 1.5, bold),
        this.getMoney(entry.netSales, bold),
        this.getMoney(entry.received, bold),
        this.getMoney(commission, bold),
      ],
    });

    return [
      ...entries.map((entry) => {
        const base = onSales ? entry.netSales : entry.received;
        const commission = this.fyo
          .pesa(base)
          .percent(summary.commissionPercent);
        return toRow(entry, round(this.fyo, commission));
      }),
      toRow(
        {
          salesPerson: summary.salesPerson,
          date: '',
          invoice: '',
          payment: '',
          party: t`Total`,
          netSales: summary.netSales,
          received: summary.received,
        },
        summary.commission,
        true
      ),
    ];
  }

  getText(value: string, width: number, bold: boolean): ReportCell {
    return { value, rawValue: value, width, align: 'left', bold };
  }

  getMoney(value: number, bold: boolean): ReportCell {
    return {
      value: this.fyo.format(this.fyo.pesa(value), 'Currency'),
      rawValue: value,
      width: 1.2,
      align: 'right',
      bold,
    };
  }
}
