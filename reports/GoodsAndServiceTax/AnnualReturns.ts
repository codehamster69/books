import { Fyo, t } from 'fyo';
import { Action } from 'fyo/model/types';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import type { ReversalReason } from 'regional/in/itc';
import { Report } from 'reports/Report';
import { ColumnField, ReportCell, ReportRow } from 'reports/types';
import { Field } from 'schemas/types';
import { saveExportData } from '../commonExporter';
import {
  CompositionCategory,
  compositionRates,
  getCmp08Data,
  getCmp08Quarter,
  UnsetSales,
} from './cmp08';
import {
  buildGstr9Json,
  Gstr9Amounts,
  Gstr9Data,
  getGstr9Data,
  sumItc,
} from './gstr9';
import {
  buildGstr4Json,
  getCompositionCategory,
  Gstr4Data,
  Gstr4Item,
  getGstr4Data,
  getUnsetSalesNote,
} from './gstr4';

type Amounts = Partial<Gstr9Amounts>;

function currentFinancialYear() {
  const today = DateTime.local();
  return today.month >= 4 ? today.year : today.year - 1;
}

const table7Rows: [string, ReversalReason][] = [
  ['7A', 'Rule 37'],
  ['7A1', 'Rule 37A'],
  ['7A2', 'Rule 38'],
  ['7C', 'Rule 42'],
  ['7D', 'Rule 43'],
  ['7E', 'Section 17(5)'],
  ['7H', 'Other'],
];

const yearOptions = () => {
  const current = currentFinancialYear();
  return [current, current - 1, current - 2].map((year) => ({
    value: String(year),
    label: `${year}-${String(year + 1).slice(2)}`,
  }));
};

/** Only a trader's exempt sales are free of the composition tax. */
const getUnsetSalesFilter = (fyo: Fyo): Field[] =>
  getCompositionCategory(fyo) === 'Trader'
    ? [
        {
          fieldtype: 'Select',
          fieldname: 'unsetSales',
          label: t`Sales with No GST Rate`,
          placeholder: t`Choose`,
          options: [
            { value: 'taxable', label: t`Taxable` },
            { value: 'exempt', label: t`Exempt` },
          ],
        } as Field,
      ]
    : [];

abstract class GstSummaryReport extends Report {
  loading = false;

  constructor(fyo: Fyo) {
    super(fyo);
    fyo.doc.observer.on('sync:SalesInvoice', () => (this.shouldRefresh = true));
    fyo.doc.observer.on(
      'sync:PurchaseInvoice',
      () => (this.shouldRefresh = true)
    );
  }

  text(value: string, width: number, bold = false): ReportCell {
    return { align: 'left', rawValue: value, value, width, bold };
  }

  money(value: number | undefined, bold = false): ReportCell {
    return {
      align: 'right',
      rawValue: value ?? '',
      value:
        value === undefined
          ? ''
          : this.fyo.format(this.fyo.pesa(value), 'Currency'),
      width: 1,
      bold,
    };
  }

  amountRow(
    section: string,
    label: string,
    amounts: Amounts,
    bold = false
  ): ReportRow {
    return {
      cells: [
        this.text(section, 0.6, bold),
        this.text(label, 2.4, bold),
        this.money(amounts.txval, bold),
        this.money(amounts.iamt, bold),
        this.money(amounts.camt, bold),
        this.money(amounts.samt, bold),
      ],
    };
  }

  getColumns(): ColumnField[] {
    return [
      { label: t`Table`, fieldname: 'section', fieldtype: 'Data', width: 0.6 },
      {
        label: t`Description`,
        fieldname: 'description',
        fieldtype: 'Data',
        width: 2.4,
      },
      { label: t`Taxable Value`, fieldname: 'txval', fieldtype: 'Currency' },
      { label: t`Integrated Tax`, fieldname: 'iamt', fieldtype: 'Currency' },
      { label: t`Central Tax`, fieldname: 'camt', fieldtype: 'Currency' },
      { label: t`State Tax`, fieldname: 'samt', fieldtype: 'Currency' },
    ];
  }
}

/** GSTR-9 figures from the books, with a JSON export. */
export class GSTR9 extends GstSummaryReport {
  static get title(): string {
    return t`GSTR-9 Annual Return`;
  }

  static reportName = 'gstr-9';

  year?: string;
  data?: Gstr9Data;

  setDefaultFilters() {
    // The return usually filed is for the year that ended last.
    this.year ??= String(currentFinancialYear() - 1);
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Select',
        fieldname: 'year',
        label: t`Financial Year`,
        options: yearOptions(),
        required: true,
      } as Field,
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.loading = true;
    try {
      this.data = await getGstr9Data(this.fyo, Number(this.year));
      this.reportData = this.getRows(this.data);
    } finally {
      this.loading = false;
    }
  }

  getRows(data: Gstr9Data): ReportRow[] {
    const none = {};
    const blank = this.amountRow('', '', none);
    const rows: ReportRow[] = [
      this.amountRow('4A', t`B2C supplies`, data.table4.b2c),
      this.amountRow('4B', t`B2B supplies`, data.table4.b2b),
      this.amountRow('4C', t`Exports with IGST`, data.table4.exports),
      this.amountRow('4D', t`Supplies to SEZ with IGST`, data.table4.sez),
      this.amountRow('4E', t`Deemed exports`, data.table4.deemed),
      this.amountRow(
        '4G',
        t`Purchases under reverse charge`,
        data.table4.reverseCharge
      ),
      this.amountRow('4I', t`Credit notes (less)`, data.table4.crNotes),
      this.amountRow(
        '4N',
        t`Supplies on which tax is payable`,
        data.taxableTurnover,
        true
      ),
      blank,
      this.amountRow('5A', t`Exports without tax`, {
        txval: data.table5.exports.txval,
      }),
      this.amountRow('5B', t`Supplies to SEZ without tax`, {
        txval: data.table5.sez.txval,
      }),
      this.amountRow('5D', t`Exempted`, { txval: data.table5.exempt.txval }),
      this.amountRow('5E', t`Nil rated`, { txval: data.table5.nil.txval }),
      this.amountRow('5F', t`Non-GST supplies`, {
        txval: data.table5.nonGst.txval,
      }),
      this.amountRow('5H', t`Credit notes (less)`, {
        txval: data.table5.crNotes.txval,
      }),
      this.amountRow(
        '5M',
        t`Turnover on which tax is not payable`,
        { txval: data.untaxedTurnover },
        true
      ),
      this.amountRow(
        '5N',
        t`Total turnover`,
        { txval: data.totalTurnover },
        true
      ),
      blank,
      this.amountRow('6B', t`ITC on inputs`, {
        ...data.itc.ip,
        txval: undefined,
      }),
      this.amountRow('6B', t`ITC on capital goods`, {
        ...data.itc.cg,
        txval: undefined,
      }),
      this.amountRow('6B', t`ITC on input services`, {
        ...data.itc.is,
        txval: undefined,
      }),
      this.amountRow(
        '6B',
        t`Total ITC on domestic purchases`,
        { ...sumItc(data.itc), txval: undefined },
        true
      ),
      this.amountRow('6C', t`ITC on reverse charge, unregistered suppliers`, {
        ...sumItc(data.itcRcmUnregistered),
        txval: undefined,
      }),
      this.amountRow('6D', t`ITC on reverse charge, registered suppliers`, {
        ...sumItc(data.itcRcmRegistered),
        txval: undefined,
      }),
      this.amountRow('6E', t`ITC on import of goods, inputs`, {
        iamt: data.itcImportGoods.ip.iamt,
      }),
      this.amountRow('6E', t`ITC on import of goods, capital goods`, {
        iamt: data.itcImportGoods.cg.iamt,
      }),
      this.amountRow('6F', t`ITC on import of services`, {
        ...data.itcImportServices,
        txval: undefined,
      }),
      this.amountRow('6H', t`ITC claimed again`, {
        ...data.itcReclaimed,
        txval: undefined,
      }),
      blank,
      ...table7Rows.map(([section, reason]) =>
        this.amountRow(section, t`ITC given back: ${reason}`, {
          ...data.itcReversed[reason],
          txval: undefined,
        })
      ),
      blank,
      this.amountRow(
        '9',
        t`Tax payable`,
        { ...data.taxableTurnover, txval: undefined },
        true
      ),
      blank,
    ];
    rows.push(
      this.amountRow('17', t`HSN summary of outward supplies`, none, true)
    );
    for (const row of data.hsnOutward) {
      rows.push(
        this.amountRow(
          '',
          `${row.hsn || t`No HSN`} ${row.uqc} @ ${row.rate}%, ${t`qty`} ${
            row.qty
          }`,
          row
        )
      );
    }
    for (const warning of data.warnings) {
      rows.push(this.amountRow('', warning, none));
    }
    return rows;
  }

  getActions(): Action[] {
    return [
      {
        group: t`Export`,
        label: 'JSON',
        type: 'primary',
        action: async () => {
          const gstin = (await this.fyo.getValue(
            ModelNameEnum.AccountingSettings,
            'gstin'
          )) as string | null;
          const { getSavePath } = await import('src/utils/ui');
          const { showToast } = await import('src/utils/interactive');
          if (!gstin) {
            showToast({
              type: 'error',
              message: t`Please set GSTIN in General Settings.`,
            });
            return;
          }
          const { filePath, canceled } = await getSavePath(
            `GSTR9_${gstin}_${this.year!}`,
            'json'
          );
          if (canceled || !filePath) {
            return;
          }
          const data =
            this.data ?? (await getGstr9Data(this.fyo, Number(this.year)));
          await saveExportData(buildGstr9Json(data, gstin), filePath);
        },
      },
    ];
  }
}

/** CMP-08 figures for a quarter, for a composition taxpayer to type in. */
export class CMP08 extends GstSummaryReport {
  static get title(): string {
    return t`CMP-08 Composition Statement`;
  }

  static reportName = 'cmp-08';

  year?: string;
  quarter?: string;
  unsetSales?: UnsetSales;

  setDefaultFilters() {
    const today = DateTime.local();
    const month = today.month;
    // The quarter that ended last.
    const quarter =
      month >= 4 && month <= 6
        ? 4
        : month <= 3
        ? 3
        : Math.floor((month - 4) / 3);
    this.year ??= String(
      quarter === 4 ? currentFinancialYear() - 1 : currentFinancialYear()
    );
    this.quarter ??= String(quarter);
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Select',
        fieldname: 'year',
        label: t`Financial Year`,
        options: yearOptions(),
        required: true,
      } as Field,
      {
        fieldtype: 'Select',
        fieldname: 'quarter',
        label: t`Quarter`,
        options: [
          { value: '1', label: t`Q1 (Apr to Jun)` },
          { value: '2', label: t`Q2 (Jul to Sep)` },
          { value: '3', label: t`Q3 (Oct to Dec)` },
          { value: '4', label: t`Q4 (Jan to Mar)` },
        ],
        required: true,
      } as Field,
      ...getUnsetSalesFilter(this.fyo),
    ];
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    const category = this.fyo.singles.AccountingSettings
      ?.compositionCategory as CompositionCategory | undefined;
    if (!category || !(category in compositionRates)) {
      this.reportData = [
        this.amountRow(
          '',
          t`Choose your composition category in Settings (GST) first.`,
          {}
        ),
      ];
      return;
    }
    this.loading = true;
    try {
      const data = await getCmp08Data(this.fyo, {
        ...getCmp08Quarter(
          Number(this.year),
          Number(this.quarter) as 1 | 2 | 3 | 4
        ),
        category,
        unsetSales: this.unsetSales || undefined,
      });
      const ask = data.unset && !this.unsetSales;
      this.reportData = [
        ...(ask
          ? [
              this.amountRow(
                '',
                getUnsetSalesNote(this.fyo, data.unset, data.unsetBills),
                {},
                true
              ),
            ]
          : []),
        this.amountRow('3(1)', t`Outward supplies (including exempt)`, {
          txval: data.outward,
          camt: data.cgst,
          samt: data.sgst,
        }),
        this.amountRow(
          '3(2)',
          t`Inward supplies on reverse charge`,
          data.reverseCharge
        ),
        this.amountRow(
          '',
          t`Tax payable at ${data.rate}% on ${this.fyo.format(
            this.fyo.pesa(data.taxedTurnover),
            'Currency'
          )}`,
          { camt: data.cgst, samt: data.sgst },
          true
        ),
        this.amountRow(
          '',
          t`Total tax payable: ${this.fyo.format(
            this.fyo.pesa(data.total),
            'Currency'
          )}`,
          {},
          true
        ),
      ];
    } finally {
      this.loading = false;
    }
  }

  getActions(): Action[] {
    return [];
  }
}

/** GSTR-4 (composition annual return) from the books, with its JSON. */
export class GSTR4 extends GstSummaryReport {
  static get title(): string {
    return t`GSTR-4 Annual Return`;
  }

  static reportName = 'gstr-4';

  year?: string;
  unsetSales?: UnsetSales;
  data?: Gstr4Data;

  setDefaultFilters() {
    this.year ??= String(currentFinancialYear() - 1);
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Select',
        fieldname: 'year',
        label: t`Financial Year`,
        options: yearOptions(),
        required: true,
      } as Field,
      ...getUnsetSalesFilter(this.fyo),
    ];
  }

  async getGstin() {
    return (await this.fyo.getValue(
      ModelNameEnum.AccountingSettings,
      'gstin'
    )) as string | null;
  }

  async setReportData() {
    this.setDefaultFilters();
    this.shouldRefresh = false;
    this.data = undefined;
    if (!getCompositionCategory(this.fyo)) {
      this.reportData = [
        this.amountRow(
          '',
          t`Choose your composition category in Settings (GST) first.`,
          {}
        ),
      ];
      return;
    }
    this.loading = true;
    try {
      this.data = await getGstr4Data(
        this.fyo,
        Number(this.year),
        this.unsetSales || undefined
      );
      this.reportData = this.getRows(this.data);
      if (!(await this.getGstin())) {
        this.reportData.unshift(
          this.amountRow('', t`Please set GSTIN in General Settings.`, {}, true)
        );
      }
    } finally {
      this.loading = false;
    }
  }

  getRows(data: Gstr4Data): ReportRow[] {
    const rows: ReportRow[] = [];
    for (const text of [...data.blockers, ...data.notes]) {
      rows.push(this.amountRow('', text, {}));
    }
    const section = (table: string, title: string) =>
      rows.push(this.amountRow(table, title, {}, true));
    const lines = (table: string, who: string, items: Gstr4Item[]) => {
      for (const item of items) {
        rows.push(this.amountRow(table, `${who} @ ${item.rt}%`, item));
      }
    };

    section('4A', t`Purchases from registered suppliers`);
    for (const row of data.b2bor) {
      lines('4A', row.ctin, row.itms);
    }
    section('4B', t`Reverse charge purchases from registered suppliers`);
    for (const row of data.b2br) {
      lines('4B', row.ctin, row.itms);
    }
    section('4C', t`Purchases from unregistered suppliers`);
    for (const row of data.b2bur) {
      const who = row.cpan || t`No PAN`;
      lines(
        '4C',
        row.rchrg === 'Y' ? t`${who}, reverse charge` : who,
        row.itms
      );
    }
    section('4D', t`Import of services`);
    lines('4D', t`Services from abroad`, data.imps);

    section('5', t`Tax as per your CMP-08 quarters (the portal fills this)`);
    rows.push(
      this.amountRow('5', t`Outward supplies (including exempt)`, {
        txval: data.cmp08.outward,
        camt: data.cmp08.cgst,
        samt: data.cmp08.sgst,
      }),
      this.amountRow(
        '5',
        t`Inward supplies on reverse charge`,
        data.cmp08.reverseCharge
      )
    );

    section('6', t`Supplies for the year by tax rate`);
    for (const row of data.outward) {
      if (row.txval !== 0) {
        rows.push(this.amountRow('6', t`Outward supplies at ${row.rt}%`, row));
      }
    }
    for (const item of data.inward) {
      rows.push(
        this.amountRow('6', t`Reverse charge purchases at ${item.rt}%`, item)
      );
    }
    return rows;
  }

  getActions(): Action[] {
    return [
      {
        group: t`Export`,
        label: 'JSON',
        type: 'primary',
        action: async () => {
          const { getSavePath } = await import('src/utils/ui');
          const { showToast } = await import('src/utils/interactive');
          const gstin = await this.getGstin();
          if (!gstin || !getCompositionCategory(this.fyo)) {
            showToast({
              type: 'error',
              message: !gstin
                ? t`Please set GSTIN in General Settings.`
                : t`Choose your composition category in Settings (GST) first.`,
            });
            return;
          }
          const year = Number(this.year);
          const data = await getGstr4Data(
            this.fyo,
            year,
            this.unsetSales || undefined
          );
          if (data.blockers.length) {
            showToast({ type: 'error', message: data.blockers[0] });
            return;
          }
          const { filePath, canceled } = await getSavePath(
            `GSTR4_${gstin}_${year}-${String(year + 1).slice(2)}`,
            'json'
          );
          if (canceled || !filePath) {
            return;
          }
          await saveExportData(buildGstr4Json(data, gstin), filePath);
        },
      },
    ];
  }
}
