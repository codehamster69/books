import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { getDaysToChequeDate } from 'utils/cheque';
import { localDay } from 'utils/localDay';

export type PostDatedCheque = {
  chequeDate: string;
  party: string;
  direction: string;
  chequeNo: string;
  bankAccount: string;
  amount: number;
  status: string;
  payment: string;
  daysToGo: number;
};

const columns: [
  keyof PostDatedCheque,
  string,
  'Data' | 'Date' | 'Currency',
  number
][] = [
  ['chequeDate', t`Cheque Date`, 'Date', 1],
  ['status', t`Status`, 'Data', 1.2],
  ['party', t`Party`, 'Data', 1.5],
  ['direction', t`Received / Issued`, 'Data', 1],
  ['chequeNo', t`Cheque No.`, 'Data', 1],
  ['bankAccount', t`Bank Account`, 'Data', 1.2],
  ['amount', t`Amount`, 'Currency', 1.2],
  ['payment', t`Entry`, 'Data', 1],
];

/**
 * Post-dated cheques saved but not yet submitted, by cheque date. Each is
 * submitted (and posts to the books) on or after its cheque date.
 */
export async function getPostDatedCheques(
  fyo: Fyo,
  options: { today: string; withinDays?: number; party?: string }
): Promise<PostDatedCheque[]> {
  const filters: Record<string, unknown> = {
    isPostDated: true,
    submitted: false,
    cancelled: false,
  };
  if (options.party) {
    filters.party = options.party;
  }

  const rows = (await fyo.db.getAllRaw(ModelNameEnum.Payment, {
    fields: [
      'name',
      'party',
      'paymentType',
      'referenceId',
      'referenceDate',
      'account',
      'paymentAccount',
      'amount',
    ],
    filters: filters as never,
    orderBy: 'referenceDate',
    order: 'asc',
  })) as {
    name: string;
    party: string;
    paymentType: string;
    referenceId: string | null;
    referenceDate: string | null;
    account: string | null;
    paymentAccount: string | null;
    amount: string | number | null;
  }[];

  const cheques: PostDatedCheque[] = [];
  for (const row of rows) {
    if (!row.referenceDate) {
      continue;
    }

    const chequeDate = localDay(row.referenceDate);
    const daysToGo = getDaysToChequeDate(chequeDate, options.today);
    if (
      options.withinDays !== undefined &&
      options.withinDays > 0 &&
      daysToGo > options.withinDays
    ) {
      continue;
    }

    const received = row.paymentType === 'Receive';
    let status = t`In ${daysToGo} days`;
    if (daysToGo === 1) {
      status = t`Tomorrow`;
    } else if (daysToGo === 0) {
      status = received ? t`Due: deposit today` : t`Due today`;
    } else if (daysToGo < 0) {
      status = received
        ? t`Overdue by ${-daysToGo} days: deposit now`
        : t`Overdue by ${-daysToGo} days`;
    }

    cheques.push({
      chequeDate,
      party: row.party ?? '',
      direction: received ? t`Received` : t`Issued`,
      chequeNo: row.referenceId ?? '',
      bankAccount: (received ? row.paymentAccount : row.account) ?? '',
      amount: fyo.pesa(row.amount ?? 0).float,
      status,
      payment: row.name,
      daysToGo,
    });
  }

  return cheques;
}

export class PostDatedCheques extends Report {
  static get title(): string {
    return t`Post-dated Cheques`;
  }

  static reportName = 'post-dated-cheques';

  asOfDate?: string;
  withinDays?: number;
  party?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    fyo.doc.observer.on(`sync:${ModelNameEnum.Payment}`, refresh);
    fyo.doc.observer.on(`submit:${ModelNameEnum.Payment}`, refresh);
    fyo.doc.observer.on(`delete:${ModelNameEnum.Payment}`, refresh);
  }

  setDefaultFilters() {
    this.asOfDate ??= DateTime.now().toISODate();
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
        fieldtype: 'Int',
        fieldname: 'withinDays',
        label: t`Due Within (Days)`,
        placeholder: t`All`,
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
    return columns.map(([fieldname, label, fieldtype, width]) => ({
      fieldname,
      label,
      fieldtype,
      width,
      align: fieldtype === 'Currency' ? 'right' : 'left',
    }));
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const cheques = await getPostDatedCheques(this.fyo, {
        today: this.asOfDate!,
        withinDays: Number(this.withinDays) || undefined,
        party: this.party,
      });
      this.reportData = cheques.map((cheque) => this.getReportRow(cheque));
    } finally {
      this.loading = false;
    }
  }

  getReportRow(cheque: PostDatedCheque): ReportRow {
    return {
      cells: columns.map(([fieldname, , fieldtype, width]): ReportCell => {
        const rawValue = cheque[fieldname];
        let value = String(rawValue);
        if (fieldtype === 'Date') {
          value = this.fyo.format(new Date(rawValue), 'Date');
        } else if (fieldtype === 'Currency') {
          value = this.fyo.format(this.fyo.pesa(rawValue), 'Currency');
        }

        return {
          value,
          rawValue,
          width,
          align: fieldtype === 'Currency' ? 'right' : 'left',
          color:
            fieldname === 'status' && cheque.daysToGo <= 0 ? 'red' : undefined,
        };
      }),
    };
  }
}
