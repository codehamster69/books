/**
 * Balance Sheet and Statement of Profit and Loss laid out as in Schedule III,
 * Division I of the Companies Act, 2013, with the notes below each. The
 * figures come from regional/in/schedule3.
 */
import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import {
  Bucket,
  PAYABLE_BUCKETS,
  RECEIVABLE_BUCKETS,
} from 'regional/in/schedule3/ageing';
import { LineKey, LINES, LINE_MAP } from 'regional/in/schedule3/lines';
import {
  getRoundingHint,
  roundTo,
  ShowIn,
  SHOW_IN,
} from 'regional/in/schedule3/rounding';
import {
  getPeriods,
  getProfitTotals,
  getScheduleData,
  Pair,
  ScheduleData,
  sumLines,
  sumSections,
} from 'regional/in/schedule3/statement';
import getCommonExportActions from 'reports/commonExporter';
import { Report } from 'reports/Report';
import { ColumnField, ReportData, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';

type NoteKey = LineKey | 'tradePayables';

type RowOptions = {
  note?: string;
  amounts?: Pair;
  bold?: boolean;
  indent?: number;
};

const PAYABLE_KEYS: LineKey[] = ['tradePayablesMsme', 'tradePayablesOthers'];

/** One note per line with a figure, Balance Sheet first; payables share one */
function getNoteNumbers(data: ScheduleData): Map<NoteKey, string> {
  const numbers = new Map<NoteKey, string>();
  for (const { key } of LINES) {
    // The ageing of dues that all became non-current still needs its note.
    const later =
      key === 'tradeReceivables'
        ? data.laterReceivables
        : key === 'tradePayablesOthers'
        ? data.laterPayables
        : [];
    if (
      ![...data.lines[key], ...later].some((v) => v !== 0n) &&
      !data.breakup[key].length
    ) {
      continue;
    }

    const note = PAYABLE_KEYS.includes(key) ? 'tradePayables' : key;
    if (!numbers.has(note)) {
      numbers.set(note, String(numbers.size + 1));
    }
  }
  return numbers;
}

abstract class ScheduleReport extends Report {
  year?: string;
  showIn?: ShowIn;
  loading = false;
  private request = 0;
  private scale = 0;
  private notes = new Map<NoteKey, string>();

  constructor(fyo: Fyo) {
    super(fyo);
    const refresh = () => (this.shouldRefresh = true);
    for (const name of [
      ModelNameEnum.Account,
      ModelNameEnum.Party,
      ModelNameEnum.JournalEntry,
      ModelNameEnum.SalesInvoice,
      ModelNameEnum.PurchaseInvoice,
      ModelNameEnum.Payment,
      ModelNameEnum.Shipment,
      ModelNameEnum.PurchaseReceipt,
    ]) {
      for (const event of ['sync', 'submit', 'cancel', 'delete']) {
        fyo.doc.observer.on(`${event}:${name}`, refresh);
      }
    }
  }

  get fiscalYearStart() {
    return this.fyo.singles.AccountingSettings?.fiscalYearStart as
      | Date
      | undefined;
  }

  get currentYear(): number {
    const today = DateTime.now();
    const [period] = getPeriods(this.fiscalYearStart, today.year);
    return period.start <= today.toISODate() ? today.year : today.year - 1;
  }

  setDefaultFilters() {
    this.year ??= String(this.currentYear);
    this.showIn ??= 'rupees';
  }

  getFilters(): Field[] {
    const years = Array.from({ length: 10 }, (_, i) => this.currentYear - i);
    return [
      {
        fieldtype: 'Select',
        fieldname: 'year',
        label: t`Financial Year`,
        options: years.map((year) => {
          const [{ start, end }] = getPeriods(this.fiscalYearStart, year);
          const label =
            start.slice(0, 4) === end.slice(0, 4)
              ? String(year)
              : `${year}-${end.slice(2, 4)}`;
          return { value: String(year), label };
        }),
      },
      {
        fieldtype: 'Select',
        fieldname: 'showIn',
        label: t`Show in`,
        options: Object.entries(SHOW_IN).map(([value, { label }]) => ({
          value,
          label,
        })),
      },
    ];
  }

  getActions(): Action[] {
    return getCommonExportActions(this);
  }

  abstract getColumnLabel(end: string): string;

  getColumns(): ColumnField[] {
    const periods = getPeriods(
      this.fiscalYearStart,
      Number(this.year ?? this.currentYear)
    );
    return [
      {
        fieldname: 'particulars',
        fieldtype: 'Data',
        label: t`Particulars`,
        width: 4.4,
        align: 'left',
      },
      {
        fieldname: 'note',
        fieldtype: 'Data',
        label: t`Note`,
        width: 0.5,
        align: 'left',
      },
      ...periods.map(({ end }, i) => ({
        fieldname: i ? 'previous' : 'current',
        fieldtype: 'Currency' as const,
        label: this.getColumnLabel(
          this.fyo.format(DateTime.fromISO(end).toJSDate(), 'Date')
        ),
        width: 1.3,
        align: 'right' as const,
      })),
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    const request = ++this.request;
    this.shouldRefresh = false;
    this.loading = true;
    try {
      const data = await getScheduleData(this.fyo, Number(this.year));
      if (request !== this.request) {
        return;
      }
      this.scale = data.scale;
      this.notes = getNoteNumbers(data);
      this.reportData = this.getRows(data);
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  abstract getRows(data: ScheduleData): ReportData;

  row(particulars: string, options: RowOptions = {}): ReportRow {
    const { note = '', amounts, bold = false, indent = 0 } = options;
    const figures = [0, 1].map((i) => {
      if (!amounts) {
        return { value: '', rawValue: '', align: 'right' as const, width: 1.3 };
      }

      const shown = roundTo(amounts[i], this.scale, this.showIn!);
      return {
        value: this.fyo.format(this.fyo.pesa(shown), 'Currency'),
        rawValue: Number(shown),
        align: 'right' as const,
        width: 1.3,
        bold,
      };
    });

    return {
      cells: [
        {
          value: particulars,
          rawValue: particulars,
          align: 'left',
          width: 4.4,
          bold,
          indent,
        },
        { value: note, rawValue: note, align: 'left', width: 0.5 },
        ...figures,
      ],
      // Rows without figures export as blanks rather than zeroes.
      isGroup: !amounts,
      level: indent,
    };
  }

  lineRow(data: ScheduleData, key: LineKey, indent = 2): ReportRow {
    const note = PAYABLE_KEYS.includes(key) ? 'tradePayables' : key;
    return this.row(LINE_MAP[key].label, {
      note: this.notes.get(note) ?? '',
      amounts: data.lines[key],
      indent,
    });
  }

  getHeader(data: ScheduleData): ReportData {
    const unit = SHOW_IN[this.showIn!].label;
    const company =
      (this.fyo.singles.AccountingSettings?.companyName as string) ?? '';
    return [
      this.row(company, { bold: true }),
      this.row(t`Amounts in ${unit}`),
      this.row(getRoundingHint(sumSections(data, 'income')[0], data.scale)),
    ];
  }

  getNotes(data: ScheduleData, keys: LineKey[]): ReportData {
    const rows: ReportData = [this.row(t`Notes`, { bold: true })];
    const done = new Set<NoteKey>();
    for (const key of keys) {
      const note = PAYABLE_KEYS.includes(key) ? 'tradePayables' : key;
      const number = this.notes.get(note);
      if (!number || done.has(note)) {
        continue;
      }
      done.add(note);

      const lines = note === 'tradePayables' ? PAYABLE_KEYS : [key];
      const title =
        note === 'tradePayables' ? t`Trade payables` : LINE_MAP[key].label;
      rows.push(
        this.row(`${number}. ${title}`, {
          bold: true,
          amounts: sumLines(data, lines),
        })
      );
      for (const line of lines) {
        const indent = note === 'tradePayables' ? 2 : 1;
        if (note === 'tradePayables' && data.breakup[line].length) {
          rows.push(this.row(LINE_MAP[line].label, { indent: 1 }));
        }
        for (const { label, amounts } of data.breakup[line]) {
          rows.push(this.row(label, { amounts, indent }));
        }
      }

      if (note === 'tradeReceivables') {
        rows.push(...this.getReceivableAgeing(data));
      } else if (note === 'tradePayables') {
        rows.push(...this.getPayableAgeing(data));
      }
    }
    return rows;
  }

  getBucketRows(buckets: Bucket[], amounts: Pair[]): ReportData {
    return buckets.map(({ label }, i) =>
      this.row(label, { amounts: amounts[i], indent: 3 })
    );
  }

  getLaterRows(label: string, amounts: Pair): ReportData {
    return amounts.some((v) => v !== 0n)
      ? [this.row(label, { amounts, indent: 2 })]
      : [];
  }

  getReceivableAgeing(data: ScheduleData): ReportData {
    return [
      this.row(t`Ageing from the due date of payment`, { indent: 1 }),
      this.row(t`Undisputed trade receivables, considered good`, {
        indent: 2,
      }),
      ...this.getBucketRows(RECEIVABLE_BUCKETS, data.receivableAgeing),
      ...this.getLaterRows(
        t`Of these, shown under Other non-current assets`,
        data.laterReceivables
      ),
      this.row(
        t`Disputed and doubtful amounts and unbilled dues are not recorded in the books, so none are shown.`,
        { indent: 1 }
      ),
    ];
  }

  getPayableAgeing(data: ScheduleData): ReportData {
    const rows = [
      this.row(t`Ageing from the due date of payment`, { indent: 1 }),
    ];
    for (const [key, title] of [
      ['msme', t`MSME`],
      ['others', t`Others`],
    ] as const) {
      const { unbilled, buckets } = data.payableAgeing[key];
      rows.push(
        this.row(title, { indent: 2 }),
        this.row(t`Unbilled`, { amounts: unbilled, indent: 3 }),
        ...this.getBucketRows(PAYABLE_BUCKETS, buckets)
      );
    }
    rows.push(
      ...this.getLaterRows(
        t`Of these, shown under Other long-term liabilities`,
        data.laterPayables
      ),
      this.row(
        t`Disputed dues are not recorded in the books, so none are shown.`,
        { indent: 1 }
      )
    );
    return rows;
  }

  getFooter(data: ScheduleData): ReportData {
    const rows: ReportData = [];
    if (data.check.length) {
      rows.push(this.row(t`Please check these accounts`, { bold: true }));
      rows.push(
        this.row(
          t`Set the Schedule III Line on an account or its group in the Chart of Accounts to move it.`,
          { indent: 1 }
        )
      );
      for (const { account, reason } of data.check) {
        rows.push(this.row(`${account}: ${reason}`, { indent: 1 }));
      }
    }

    rows.push(this.row(t`Not included`, { bold: true }));
    for (const text of [
      t`Cash flow statement.`,
      t`Additional regulatory information, such as the ratios.`,
      t`Earnings per share, because the number of shares is not recorded.`,
      t`Share capital details, the fixed asset schedule, MSME interest and the other written disclosures.`,
    ]) {
      rows.push(this.row(text, { indent: 1 }));
    }
    return rows;
  }
}

export class ScheduleBalanceSheet extends ScheduleReport {
  static get title(): string {
    return t`Balance Sheet (Schedule III)`;
  }

  static reportName = 'balance-sheet-schedule-iii';

  getColumnLabel(date: string) {
    return t`As at ${date}`;
  }

  getRows(data: ScheduleData): ReportData {
    const line = (key: LineKey) => this.lineRow(data, key);
    const head = (text: string, indent = 1) =>
      this.row(text, { bold: indent === 0, indent });
    const equityAndLiabilities = sumSections(
      data,
      'shareholders',
      'shareApplication',
      'nonCurrentLiabilities',
      'currentLiabilities'
    );
    const assets = sumSections(data, 'nonCurrentAssets', 'currentAssets');

    return [
      ...this.getHeader(data),
      head(t`I. Equity and Liabilities`, 0),
      head(t`(1) Shareholders' funds`),
      line('shareCapital'),
      line('reserves'),
      line('shareWarrants'),
      this.lineRow(data, 'shareApplication', 1),
      head(t`(3) Non-current liabilities`),
      line('longTermBorrowings'),
      line('deferredTaxLiabilities'),
      line('otherLongTermLiabilities'),
      line('longTermProvisions'),
      head(t`(4) Current liabilities`),
      line('shortTermBorrowings'),
      head(t`Trade payables`, 2),
      this.lineRow(data, 'tradePayablesMsme', 3),
      this.lineRow(data, 'tradePayablesOthers', 3),
      line('otherCurrentLiabilities'),
      line('shortTermProvisions'),
      this.row(t`Total`, { amounts: equityAndLiabilities, bold: true }),
      head(t`II. Assets`, 0),
      head(t`(1) Non-current assets`),
      head(t`Property, Plant and Equipment and Intangible assets`, 2),
      this.lineRow(data, 'propertyPlantEquipment', 3),
      this.lineRow(data, 'intangibleAssets', 3),
      this.lineRow(data, 'capitalWorkInProgress', 3),
      this.lineRow(data, 'intangiblesUnderDevelopment', 3),
      line('nonCurrentInvestments'),
      line('deferredTaxAssets'),
      line('longTermLoans'),
      line('otherNonCurrentAssets'),
      head(t`(2) Current assets`),
      line('currentInvestments'),
      line('inventories'),
      line('tradeReceivables'),
      line('cash'),
      line('shortTermLoans'),
      line('otherCurrentAssets'),
      this.row(t`Total`, { amounts: assets, bold: true }),
      ...this.getNotes(data, getKeys('BalanceSheet')),
      ...this.getFooter(data),
    ];
  }
}

export class ScheduleProfitAndLoss extends ScheduleReport {
  static get title(): string {
    return t`Profit and Loss (Schedule III)`;
  }

  static reportName = 'profit-and-loss-schedule-iii';

  getColumnLabel(date: string) {
    return t`Year ended ${date}`;
  }

  getRows(data: ScheduleData): ReportData {
    const totals = getProfitTotals(data);
    const line = (key: LineKey, indent = 1) => this.lineRow(data, key, indent);
    const total = (text: string, amounts: Pair) =>
      this.row(text, { amounts, bold: true });

    return [
      ...this.getHeader(data),
      line('revenue', 0),
      line('otherIncome', 0),
      total(t`III. Total Income (I + II)`, totals.totalIncome),
      this.row(t`IV. Expenses`, { bold: true }),
      line('materialsConsumed'),
      line('purchases'),
      line('inventoryChanges'),
      line('employeeBenefits'),
      line('financeCosts'),
      line('depreciation'),
      line('otherExpenses'),
      total(t`Total expenses`, totals.totalExpenses),
      total(
        t`V. Profit before exceptional and extraordinary items and tax`,
        totals.beforeExceptional
      ),
      line('exceptionalItems', 0),
      total(
        t`VII. Profit before extraordinary items and tax`,
        totals.beforeExtraordinary
      ),
      line('extraordinaryItems', 0),
      total(t`IX. Profit before tax`, totals.beforeTax),
      this.row(t`X. Tax expense`),
      line('currentTax'),
      line('deferredTax'),
      total(
        t`XI. Profit (Loss) for the period from continuing operations`,
        totals.continuing
      ),
      line('discontinuingProfit', 0),
      line('discontinuingTax', 0),
      total(
        t`XIV. Profit/(loss) from discontinuing operations (after tax)`,
        totals.discontinuing
      ),
      total(t`XV. Profit/(Loss) for the period`, totals.profit),
      ...this.getNotes(data, getKeys('ProfitAndLoss')),
      ...this.getFooter(data),
    ];
  }
}

function getKeys(statement: 'BalanceSheet' | 'ProfitAndLoss') {
  return LINES.filter((l) => l.statement === statement).map((l) => l.key);
}
