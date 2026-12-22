import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { getDaysOverdue, getOverdueInterest } from 'utils/credit';
import { localDay } from 'utils/localDay';

export type OverdueBill = {
  party: string;
  name: string;
  date: string;
  dueDate: string;
  outstanding: number;
  daysOverdue: number;
  rate: number;
  interest: number;
};

type BillType = 'Receivable' | 'Payable';

const columns: [
  keyof OverdueBill,
  string,
  'Data' | 'Date' | 'Int' | 'Float' | 'Currency',
  number
][] = [
  ['party', t`Party`, 'Data', 1.5],
  ['name', t`Bill`, 'Data', 1],
  ['date', t`Bill Date`, 'Date', 1],
  ['dueDate', t`Due Date`, 'Date', 1],
  ['daysOverdue', t`Days Overdue`, 'Int', 0.8],
  ['outstanding', t`Pending`, 'Currency', 1.2],
  ['rate', t`Interest %`, 'Float', 0.8],
  ['interest', t`Interest`, 'Currency', 1.2],
];

/**
 * Bill-wise pending amounts with days overdue and simple interest at the
 * party's rate (or a rate set in the filter). Pending amounts are the
 * current balances; interest runs up to the "Interest Up To" date.
 */
export async function getOverdueBills(
  fyo: Fyo,
  options: {
    billType: BillType;
    asOfDate: string;
    party?: string;
    overdueOnly?: boolean;
    rate?: number;
  }
): Promise<OverdueBill[]> {
  const schemaName =
    options.billType === 'Payable'
      ? ModelNameEnum.PurchaseInvoice
      : ModelNameEnum.SalesInvoice;

  const filters: Record<string, unknown> = {
    submitted: true,
    cancelled: false,
  };
  if (options.party) {
    filters.party = options.party;
  }

  const bills = (await fyo.db.getAllRaw(schemaName, {
    fields: [
      'name',
      'party',
      'date',
      'dueDate',
      'outstandingAmount',
      'returnAgainst',
    ],
    filters: filters as never,
    orderBy: 'date',
    order: 'asc',
  })) as {
    name: string;
    party: string;
    date: string;
    dueDate: string | null;
    outstandingAmount: string | number | null;
    returnAgainst: string | null;
  }[];

  const parties = (await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'interestRate'],
  })) as { name: string; interestRate: number | null }[];
  const rates = new Map(parties.map((p) => [p.name, p.interestRate ?? 0]));

  const result: OverdueBill[] = [];
  for (const bill of bills) {
    const outstanding = fyo.pesa(bill.outstandingAmount ?? 0).float;
    if (bill.returnAgainst || outstanding <= 0) {
      continue;
    }

    const date = localDay(bill.date);
    const dueDate = bill.dueDate ? localDay(bill.dueDate) : date;
    if (date > options.asOfDate) {
      continue;
    }

    const daysOverdue = getDaysOverdue(dueDate, options.asOfDate);
    if (options.overdueOnly && daysOverdue <= 0) {
      continue;
    }

    const rate = options.rate || rates.get(bill.party) || 0;
    result.push({
      party: bill.party,
      name: bill.name,
      date,
      dueDate,
      outstanding,
      daysOverdue,
      rate,
      interest: getOverdueInterest(outstanding, rate, daysOverdue),
    });
  }

  return result.sort(
    (a, b) =>
      a.party.localeCompare(b.party) || a.dueDate.localeCompare(b.dueDate)
  );
}

export class OverdueBills extends Report {
  static get title(): string {
    return t`Overdue Bills and Interest`;
  }

  static reportName = 'overdue-bills';

  billType?: BillType;
  asOfDate?: string;
  party?: string;
  overdueOnly?: boolean;
  rate?: number;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Payment,
      ModelNameEnum.Party,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
  }

  setDefaultFilters() {
    this.billType ??= 'Receivable';
    this.asOfDate ??= DateTime.now().toISODate();
    this.overdueOnly ??= true;
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Select',
        fieldname: 'billType',
        label: t`Bills`,
        options: [
          { label: t`Receivable (Sales)`, value: 'Receivable' },
          { label: t`Payable (Purchases)`, value: 'Payable' },
        ],
      },
      {
        fieldtype: 'Date',
        fieldname: 'asOfDate',
        label: t`Interest Up To`,
        placeholder: t`Interest Up To`,
        required: true,
      },
      {
        fieldtype: 'Link',
        fieldname: 'party',
        target: 'Party',
        label: t`Party`,
        placeholder: t`Party`,
      },
      {
        fieldtype: 'Float',
        fieldname: 'rate',
        label: t`Interest % (blank: party's rate)`,
        placeholder: t`Party's rate`,
      },
      {
        fieldtype: 'Check',
        fieldname: 'overdueOnly',
        label: t`Only Overdue`,
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  getColumns(): ColumnField[] {
    return columns.map(([fieldname, label, fieldtype, width]) => ({
      fieldname,
      label,
      fieldtype,
      width,
      align: ['Data', 'Date'].includes(fieldtype) ? 'left' : 'right',
    }));
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const bills = await getOverdueBills(this.fyo, {
        billType: this.billType!,
        asOfDate: this.asOfDate!,
        party: this.party,
        overdueOnly: !!this.overdueOnly,
        rate: Number(this.rate) || 0,
      });
      this.reportData = bills.map((bill) => this.getReportRow(bill));
      if (bills.length) {
        this.reportData.push(this.getTotalRow(bills));
      }
    } finally {
      this.loading = false;
    }
  }

  getReportRow(bill: OverdueBill, bold = false): ReportRow {
    return {
      cells: columns.map(([fieldname, , fieldtype, width]): ReportCell => {
        const rawValue = bill[fieldname];
        let value = String(rawValue);
        if (fieldtype === 'Date') {
          value = rawValue ? this.fyo.format(new Date(rawValue), 'Date') : '';
        } else if (fieldtype === 'Currency') {
          value = this.fyo.format(this.fyo.pesa(rawValue), 'Currency');
        } else if (fieldname === 'rate' || fieldname === 'daysOverdue') {
          value = rawValue ? String(rawValue) : '';
        }

        return {
          value,
          rawValue,
          width,
          bold,
          align: ['Data', 'Date'].includes(fieldtype) ? 'left' : 'right',
          color:
            fieldname === 'daysOverdue' && (rawValue as number) > 0
              ? 'red'
              : undefined,
        };
      }),
    };
  }

  getTotalRow(bills: OverdueBill[]): ReportRow {
    const total = (key: 'outstanding' | 'interest') =>
      bills.reduce((sum, b) => sum.add(b[key]), this.fyo.pesa(0)).float;
    return this.getReportRow(
      {
        party: t`Total`,
        name: '',
        date: '',
        dueDate: '',
        daysOverdue: 0,
        outstanding: total('outstanding'),
        rate: 0,
        interest: total('interest'),
      },
      true
    );
  }
}
