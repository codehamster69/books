import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import {
  getInterestDays,
  getMsmeInterestRate,
  getMsmePaymentDays,
} from 'regional/in/msme-rules';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { DEFAULT_MONEY_SCALE } from 'utils/exactMoney';

export type MsmeView = 'All' | 'Late' | 'Form1';

export type MsmeDue = {
  party: string;
  name: string;
  billNo: string;
  date: string;
  daysAllowed: number;
  dueBy: string;
  outstanding: number;
  daysLate: number;
  amountLate: number;
  interest: number;
};

/** MSME Form 1 lists amounts unpaid for more than these many days. */
const FORM_1_DAYS = 45;

const columns: [
  keyof MsmeDue,
  string,
  'Data' | 'Date' | 'Int' | 'Currency',
  number
][] = [
  ['party', t`Supplier`, 'Data', 2],
  ['billNo', t`Bill No`, 'Data', 1],
  ['name', t`Voucher`, 'Data', 1],
  ['date', t`Bill Date`, 'Date', 1],
  ['daysAllowed', t`Days Allowed`, 'Int', 0.7],
  ['dueBy', t`Due By`, 'Date', 1],
  ['outstanding', t`Outstanding`, 'Currency', 1.2],
  ['daysLate', t`Days Late`, 'Int', 0.7],
  ['amountLate', t`Amount Late`, 'Currency', 1.2],
  ['interest', t`Interest`, 'Currency', 1],
];

/** s.16: compound interest with monthly rests, on the amount still unpaid. */
function getInterest(
  amount: Money,
  dueBy: string,
  asOfDate: string,
  zero: Money
): Money {
  let principal = amount;
  let accrued = zero;
  for (const { day, isMonthEnd } of getInterestDays(dueBy, asOfDate)) {
    accrued = accrued.add(principal.mul(getMsmeInterestRate(day) / 36500));
    if (isMonthEnd) {
      principal = principal.add(accrued);
      accrued = zero;
    }
  }
  return principal.add(accrued).sub(amount);
}

/**
 * Unpaid bills of Micro and Small suppliers (traders excluded) as on a date.
 *
 * Days run from the bill date (the supplier's invoice date, else the voucher
 * date): the date of acceptance of the goods, from which the Act counts, is
 * not recorded in Ledra.
 *
 * Interest is only on the amount still unpaid on the date; interest on parts
 * already paid late is not included.
 */
export async function getMsmeDues(
  fyo: Fyo,
  options: { asOfDate: string; view?: MsmeView }
): Promise<MsmeDue[]> {
  const { asOfDate, view = 'All' } = options;
  const parties = (await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'msmeType', 'msmeTrader', 'msmePaymentDays'],
    filters: { msmeType: ['in', ['Micro', 'Small']] },
  })) as {
    name: string;
    msmeTrader: number | null;
    msmePaymentDays: number | null;
  }[];
  const suppliers = new Map(
    parties.filter((p) => !p.msmeTrader).map((p) => [p.name, p])
  );
  if (!suppliers.size) {
    return [];
  }

  const zero = fyo.pesa(0);
  const store = zero.store;
  const dot = store.indexOf('.');
  const balances = await fyo.db.getOutstanding({
    invoiceType: ModelNameEnum.PurchaseInvoice,
    asOfDate,
    moneyScale: dot === -1 ? DEFAULT_MONEY_SCALE : store.length - dot - 1,
    byBill: true,
  });
  // With `byBill`, `party` holds the bill's name.
  const outstandingByBill = new Map(balances.map((b) => [b.party, b.total]));

  const bills = (await fyo.db.getAll(ModelNameEnum.PurchaseInvoice, {
    fields: ['name', 'party', 'date', 'billNo', 'billDate', 'returnAgainst'],
    filters: {
      party: ['in', [...suppliers.keys()]],
      submitted: true,
    },
  })) as {
    name: string;
    party: string;
    date: Date;
    billNo?: string;
    billDate?: Date;
    returnAgainst?: string;
  }[];

  const result: MsmeDue[] = [];
  const asOf = DateTime.fromISO(asOfDate);
  for (const bill of bills) {
    const outstanding = fyo.pesa(outstandingByBill.get(bill.name) ?? 0);
    if (bill.returnAgainst || !outstanding.isPositive()) {
      continue;
    }

    const billed = DateTime.fromJSDate(bill.billDate || bill.date).startOf(
      'day'
    );
    const age = Math.round(asOf.diff(billed, 'days').days);
    const daysAllowed = getMsmePaymentDays(
      suppliers.get(bill.party)!.msmePaymentDays
    );
    const dueBy = billed.plus({ days: daysAllowed }).toISODate();
    const daysLate = Math.max(age - daysAllowed, 0);
    if (
      (view === 'Late' && !daysLate) ||
      (view === 'Form1' && age <= FORM_1_DAYS)
    ) {
      continue;
    }

    result.push({
      party: bill.party,
      name: bill.name,
      billNo: bill.billNo ?? '',
      date: billed.toISODate(),
      daysAllowed,
      dueBy,
      outstanding: outstanding.float,
      daysLate,
      amountLate: daysLate ? outstanding.float : 0,
      interest: daysLate
        ? getInterest(outstanding, dueBy, asOfDate, zero).float
        : 0,
    });
  }

  return result.sort(
    (a, b) => a.party.localeCompare(b.party) || a.date.localeCompare(b.date)
  );
}

export class MsmeDues extends Report {
  static title = t`MSME Dues`;
  static reportName = 'msme-dues';

  asOfDate?: string;
  view?: MsmeView;
  loading = false;
  private request = 0;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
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
    this.asOfDate ??= DateTime.now().toISODate();
    this.view ??= 'All';
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'asOfDate',
        label: t`As of Date`,
        placeholder: t`As of Date`,
        required: true,
      },
      {
        fieldtype: 'Select',
        fieldname: 'view',
        label: t`Show`,
        options: [
          { label: t`All Unpaid Bills`, value: 'All' },
          { label: t`Only Late Bills`, value: 'Late' },
          { label: t`Form 1 (more than 45 days)`, value: 'Form1' },
        ],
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
    const request = ++this.request;
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const dues = await getMsmeDues(this.fyo, {
        asOfDate: this.asOfDate!,
        view: this.view,
      });
      if (request !== this.request) {
        return;
      }
      this.reportData = dues.map((due) => this.getReportRow(due));
      if (dues.length) {
        this.reportData.push(this.getTotalRow(dues));
      }
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  getReportRow(due: Partial<MsmeDue>, bold = false): ReportRow {
    return {
      cells: columns.map(([fieldname, , fieldtype, width]): ReportCell => {
        const rawValue = due[fieldname] ?? '';
        let value = String(rawValue);
        if (rawValue === '') {
          value = '';
        } else if (fieldtype === 'Date') {
          value = this.fyo.format(
            DateTime.fromISO(String(rawValue)).toJSDate(),
            'Date'
          );
        } else if (fieldtype === 'Currency') {
          value = this.fyo.format(this.fyo.pesa(rawValue), 'Currency');
        }

        return {
          value,
          rawValue,
          width,
          bold,
          align: ['Data', 'Date'].includes(fieldtype) ? 'left' : 'right',
          color:
            fieldname === 'daysLate' && Number(rawValue) > 0
              ? 'red'
              : undefined,
        };
      }),
    };
  }

  getTotalRow(dues: MsmeDue[]): ReportRow {
    const total = (key: 'outstanding' | 'amountLate' | 'interest') =>
      dues.reduce((sum, d) => sum.add(d[key]), this.fyo.pesa(0)).float;
    // The Income-tax Act, 2025 applies from 1 April 2026.
    const section =
      this.asOfDate! >= '2026-04-01' ? t`section 37(2)(g)` : t`section 43B(h)`;
    return this.getReportRow(
      {
        party: t`Total late (not allowed under ${section} if unpaid on 31 March)`,
        outstanding: total('outstanding'),
        amountLate: total('amountLate'),
        interest: total('interest'),
      },
      true
    );
  }
}
