import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { getUnpaidCredits, UnpaidCredit as Row } from 'regional/in/itc';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

type FieldName = Exclude<keyof Row, 'type'> | 'action';

const columns: [FieldName, string, 'Data' | 'Date' | 'Currency', number][] = [
  ['party', t`Supplier`, 'Data', 1.6],
  ['billNo', t`Bill No`, 'Data', 1],
  ['name', t`Voucher`, 'Data', 1],
  ['date', t`Bill Date`, 'Date', 1],
  ['payBy', t`180 Days End On`, 'Date', 1],
  ['unpaid', t`Unpaid`, 'Currency', 1.1],
  ['action', t`What to Do`, 'Data', 1.3],
  ['igst', t`Integrated Tax`, 'Currency', 1],
  ['cgst', t`Central Tax`, 'Currency', 1],
  ['sgst', t`State Tax`, 'Currency', 1],
];

/** Makes a draft entry for each bill that has none waiting to be posted. */
export async function makeReversals(
  fyo: Fyo,
  asOfDate: string
): Promise<number> {
  const drafts = await fyo.db.getAllRaw(ModelNameEnum.ItcReversal, {
    fields: ['purchaseInvoice'],
    filters: { reason: 'Rule 37', submitted: false },
  });
  const waiting = new Set(drafts.map((row) => String(row.purchaseInvoice)));
  let made = 0;
  for (const row of await getUnpaidCredits(fyo, asOfDate)) {
    if (waiting.has(row.name)) {
      continue;
    }
    await fyo.doc
      .getNewDoc(ModelNameEnum.ItcReversal, {
        date: asOfDate,
        type: row.type,
        reason: 'Rule 37',
        purchaseInvoice: row.name,
        igst: row.igst,
        cgst: row.cgst,
        sgst: row.sgst,
      })
      .sync();
    made++;
  }
  return made;
}

/** Bills whose GST credit has to go back, or may be taken back (rule 37). */
export class UnpaidCredit extends Report {
  static get title(): string {
    return t`Bills Unpaid for 180 Days`;
  }

  static reportName = 'bills-unpaid-180-days';

  asOfDate?: string;
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Payment,
      ModelNameEnum.ItcReversal,
    ]) {
      fyo.doc.observer.on(`sync:${name}`, refresh);
      fyo.doc.observer.on(`submit:${name}`, refresh);
      fyo.doc.observer.on(`cancel:${name}`, refresh);
    }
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
    ];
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

  getActions(): Action[] {
    return [
      {
        group: t`Make Entries`,
        label: t`For all these bills`,
        type: 'primary',
        action: async () => {
          const made = await makeReversals(this.fyo, this.asOfDate!);
          const { showToast } = await import('src/utils/interactive');
          const { routeTo } = await import('src/utils/ui');
          showToast({
            type: 'success',
            message: made
              ? t`Entries made: ${made}. Check each one and submit it.`
              : t`Nothing new to make.`,
          });
          await routeTo(`/list/${ModelNameEnum.ItcReversal}`);
        },
      },
      ...getCommonExportActions(this),
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const rows = await getUnpaidCredits(this.fyo, this.asOfDate!);
      this.reportData = rows.map((row) => this.getReportRow(row));
    } finally {
      this.loading = false;
    }
  }

  getReportRow(row: Row): ReportRow {
    const values = {
      ...row,
      action:
        row.type === 'Reverse' ? t`Give credit back` : t`Take credit again`,
    };
    return {
      document: { schemaName: ModelNameEnum.PurchaseInvoice, name: row.name },
      cells: columns.map(([fieldname, , fieldtype, width]): ReportCell => {
        const value = values[fieldname];
        const isMoney = typeof value !== 'string';
        return {
          rawValue: isMoney ? value.float : value,
          value: isMoney
            ? this.fyo.format(value, 'Currency')
            : fieldtype === 'Date'
            ? this.fyo.format(DateTime.fromISO(value).toJSDate(), 'Date')
            : value,
          width,
          align: isMoney ? 'right' : 'left',
        };
      }),
    };
  }
}
