import { t } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { LedgerReport } from 'reports/LedgerReport';
import {
  ColumnField,
  LedgerGroupBy,
  LedgerPage,
  LedgerSum,
  LedgerEntry,
  RawLedgerEntry,
  ReportData,
  ReportRow,
} from 'reports/types';
import { Field, FieldTypeEnum } from 'schemas/types';
import { QueryFilter } from 'utils/db/types';
import { unitsFromParts, unitsToNumber } from 'utils/exactMoney';

type ReferenceType =
  | ModelNameEnum.SalesInvoice
  | ModelNameEnum.PurchaseInvoice
  | ModelNameEnum.Payment
  | ModelNameEnum.JournalEntry
  | ModelNameEnum.Shipment
  | ModelNameEnum.PurchaseReceipt
  | 'All';

export class GeneralLedger extends LedgerReport {
  static get title(): string {
    return t`General Ledger`;
  }

  static reportName = 'general-ledger';
  usePagination = true;
  loading = false;

  ascending = false;
  reverted = false;
  referenceType: ReferenceType = 'All';
  groupBy: LedgerGroupBy = 'none';
  showOpening = false;
  page = 1;
  pageSize = 500;
  rowCount = 0;
  private request = 0;

  get pageCount() {
    return Math.max(1, Math.ceil(this.rowCount / this.pageSize));
  }

  async setPage(page: number) {
    this.page = page;
    await this.setReportData();
  }

  setDefaultFilters() {
    if (!this.toDate) {
      this.toDate = DateTime.now().toISODate();
      this.fromDate = DateTime.now().minus({ years: 1 }).toISODate();
    }
  }

  async setReportData(filter?: string) {
    if (filter) {
      this.page = 1;
    }
    const request = ++this.request;
    this.loading = true;
    try {
      const result = await this.fetchPage(this.page, this.pageSize);
      const opening = await this.getOpeningBalance();
      if (request !== this.request) {
        return;
      }

      this.page = result.page;
      this.rowCount = result.count;
      this._rawData = this._parseEntries(result.rows);
      this.reportData = this.renderPage(
        result,
        this._rawData,
        this.pageSize,
        opening
      );
      this.shouldRefresh = false;
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  /**
   * Balance of the filtered account before From Date, as Tally shows at the
   * top of a ledger. Only for one account listed as a single run of entries:
   * with several accounts, or entries grouped by party or voucher, one
   * opening figure would mean nothing.
   */
  async getOpeningBalance(): Promise<bigint | null> {
    if (
      !this.showOpening ||
      !this.account ||
      !this.fromDate ||
      (this.groupBy !== 'none' && this.groupBy !== 'account')
    ) {
      return null;
    }

    const filters = this._getQueryFilters();
    filters.date = ['<', this.fromDate as string];
    const before = await this.fyo.db.getGeneralLedgerPage({
      filters,
      ascending: true,
      groupBy: 'none',
      page: 1,
      pageSize: 1,
      outputSummary: true,
    });
    return balanceUnits(before.closing);
  }

  private fetchPage(page: number, pageSize: number, outputSummary = false) {
    return this.fyo.db.getGeneralLedgerPage({
      filters: this._getQueryFilters(),
      ascending: this.ascending,
      groupBy: this.groupBy,
      page,
      pageSize,
      outputSummary,
    });
  }

  async getOutputData() {
    if (this.pageCount === 1) {
      return this.reportData;
    }

    // Print and export request all filtered rows. Read in batches independently
    // of the active page, and apply group/closing summaries exactly once.
    const summary = await this.fetchPage(1, this.pageSize, true);
    const opening = await this.getOpeningBalance();
    const filters = this._getQueryFilters();
    const entries: LedgerEntry[] = [];
    const fields = [
      'name',
      'account',
      'date',
      'debit',
      'credit',
      'referenceType',
      'referenceName',
      'party',
      'reverted',
      'reverts',
    ];
    const limit = 5000;
    for (let offset = 0; offset < summary.count; offset += limit) {
      const rows = (await this.fyo.db.getAllRaw(
        ModelNameEnum.AccountingLedgerEntry,
        {
          fields,
          filters,
          orderBy: ['date', 'created', 'rowid'],
          order: this.ascending ? 'asc' : 'desc',
          offset,
          limit,
        }
      )) as RawLedgerEntry[];
      entries.push(...this._parseEntries(rows));
    }

    return this.renderPage(summary, entries, this.pageSize, opening);
  }

  private renderPage(
    page: LedgerPage,
    rows: LedgerEntry[],
    pageSize: number,
    broughtForward: bigint | null = null
  ): ReportData {
    const groups = new Map<string | null | undefined, LedgerEntry[]>();
    for (const row of rows) {
      const key = this.groupBy === 'none' ? undefined : row[this.groupBy];
      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key)!.push(row);
    }

    const entries: LedgerEntry[] = [];
    if (broughtForward !== null && page.page === 1) {
      entries.push(
        summaryEntry(
          -1,
          t`Opening Balance`,
          null,
          null,
          unitsToNumber(broughtForward)
        )
      );
    }
    // Running balances count the opening only when entries run oldest first.
    const carried =
      broughtForward !== null && this.ascending ? broughtForward : 0n;
    const openings = new Map(page.openings.map((row) => [row.groupKey, row]));
    const totals = new Map(page.groupTotals.map((row) => [row.groupKey, row]));
    let index = (page.page - 1) * pageSize;
    for (const [key, group] of groups) {
      const opening = openings.get(key);
      let balance = carried + (opening ? balanceUnits(opening) : 0n);
      if (opening) {
        entries.push(
          summaryEntry(-1, t`Opening`, null, null, unitsToNumber(balance))
        );
      }
      for (const row of group) {
        balance += row.debitUnits! - row.creditUnits!;
        row.balance = unitsToNumber(balance);
        row.index = String(++index);
        entries.push(row);
      }
      const total = totals.get(key);
      if (total) {
        entries.push(totalEntry(-1, t`Total`, total), summaryEntry(-3, ''));
      }
    }

    if (entries.at(-1)?.name !== -3) {
      entries.push(summaryEntry(-3, ''));
    }
    const closing = totalEntry(-2, t`Closing`, page.closing);
    if (broughtForward !== null) {
      closing.balance = unitsToNumber(
        broughtForward + balanceUnits(page.closing)
      );
    }
    entries.push(closing);
    return entries.map((entry) => this._getRowFromEntry(entry, this.columns));
  }

  _getRowFromEntry(entry: LedgerEntry, columns: ColumnField[]): ReportRow {
    if (entry.name === -3) {
      return {
        isEmpty: true,
        cells: columns.map((c) => ({
          rawValue: '',
          value: '',
          width: c.width ?? 1,
        })),
      };
    }

    const row: ReportRow = { cells: [] };
    if (entry.name > 0 && entry.referenceType && entry.referenceName) {
      // Enter or a click on an entry opens its voucher.
      row.document = {
        schemaName: entry.referenceType,
        name: entry.referenceName,
      };
    }

    for (const col of columns) {
      const align = col.align ?? 'left';
      const width = col.width ?? 1;
      const fieldname = col.fieldname;

      // columns never name the bigint unit fields
      let value = entry[fieldname as keyof LedgerEntry] as Exclude<
        LedgerEntry[keyof LedgerEntry],
        bigint
      >;
      const rawValue = value;
      if (value === null || value === undefined) {
        value = '';
      }

      if (value instanceof Date) {
        value = this.fyo.format(value, FieldTypeEnum.Date);
      }

      if (typeof value === 'number' && fieldname !== 'index') {
        value = this.fyo.format(value, FieldTypeEnum.Currency);
      }

      if (typeof value === 'boolean' && fieldname === 'reverted') {
        value = value ? t`Reverted` : '';
      } else {
        value = String(value);
      }

      if (fieldname === 'referenceType') {
        value = this.fyo.schemaMap[value]?.label ?? value;
      }

      row.cells.push({
        italics: entry.name === -1,
        bold: entry.name === -2,
        value,
        rawValue,
        align,
        width,
      });
    }

    return row;
  }

  _getQueryFilters(): QueryFilter {
    const filters: QueryFilter = {};
    const stringFilters = ['account', 'party', 'referenceName'];

    for (const sf of stringFilters) {
      const value = this[sf];
      if (value === undefined) {
        continue;
      }

      filters[sf] = value as string;
    }

    if (this.referenceType !== 'All') {
      filters.referenceType = this.referenceType as string;
    }

    if (this.toDate) {
      filters.date ??= [];
      (filters.date as string[]).push('<=', this.toDate as string);
    }

    if (this.fromDate) {
      filters.date ??= [];
      (filters.date as string[]).push('>=', this.fromDate as string);
    }

    if (!this.reverted) {
      filters.reverted = false;
    }

    return filters;
  }

  getFilters() {
    const refTypeOptions = [
      { label: t`All`, value: 'All' },
      { label: t`Sales Invoices`, value: 'SalesInvoice' },
      { label: t`Purchase Invoices`, value: 'PurchaseInvoice' },
      { label: t`Payments`, value: 'Payment' },
      { label: t`Journal Entries`, value: 'JournalEntry' },
    ];

    if (!this.fyo.singles.AccountingSettings?.enableInventory) {
      refTypeOptions.push(
        { label: t`Shipment`, value: 'Shipment' },
        { label: t`Purchase Receipt`, value: 'PurchaseReceipt' }
      );
    }

    return [
      {
        fieldtype: 'Select',
        options: refTypeOptions,
        label: t`Ref Type`,
        fieldname: 'referenceType',
        placeholder: t`Ref Type`,
      },
      {
        fieldtype: 'DynamicLink',
        label: t`Ref. Name`,
        references: 'referenceType',
        placeholder: t`Ref Name`,
        emptyMessage: t`Change Ref Type`,
        fieldname: 'referenceName',
      },
      {
        fieldtype: 'Link',
        target: 'Account',
        placeholder: t`Account`,
        label: t`Account`,
        fieldname: 'account',
      },
      {
        fieldtype: 'Link',
        target: 'Party',
        label: t`Party`,
        placeholder: t`Party`,
        fieldname: 'party',
      },
      {
        fieldtype: 'Date',
        placeholder: t`From Date`,
        label: t`From Date`,
        fieldname: 'fromDate',
      },
      {
        fieldtype: 'Date',
        placeholder: t`To Date`,
        label: t`To Date`,
        fieldname: 'toDate',
      },
      {
        fieldtype: 'Select',
        label: t`Group By`,
        fieldname: 'groupBy',
        options: [
          { label: t`None`, value: 'none' },
          { label: t`Party`, value: 'party' },
          { label: t`Account`, value: 'account' },
          { label: t`Reference`, value: 'referenceName' },
        ],
      },
      {
        fieldtype: 'Check',
        label: t`Include Cancelled`,
        fieldname: 'reverted',
      },
      {
        fieldtype: 'Check',
        label: t`Ascending Order`,
        fieldname: 'ascending',
      },
      {
        fieldtype: 'Check',
        label: t`Opening Balance`,
        fieldname: 'showOpening',
      },
    ] as Field[];
  }

  getColumns(): ColumnField[] {
    let columns = [
      {
        label: '#',
        fieldtype: 'Int',
        fieldname: 'index',
        align: 'right',
        width: 0.5,
      },
      {
        label: t`Account`,
        fieldtype: 'Link',
        fieldname: 'account',
        width: 1.5,
      },
      {
        label: t`Date`,
        fieldtype: 'Date',
        fieldname: 'date',
      },
      {
        label: t`Debit`,
        fieldtype: 'Currency',
        fieldname: 'debit',
        align: 'right',
        width: 1.25,
      },
      {
        label: t`Credit`,
        fieldtype: 'Currency',
        fieldname: 'credit',
        align: 'right',
        width: 1.25,
      },
      {
        label: t`Balance`,
        fieldtype: 'Currency',
        fieldname: 'balance',
        align: 'right',
        width: 1.25,
      },
      {
        label: t`Party`,
        fieldtype: 'Link',
        fieldname: 'party',
      },
      {
        label: t`Ref Name`,
        fieldtype: 'Data',
        fieldname: 'referenceName',
      },
      {
        label: t`Ref Type`,
        fieldtype: 'Data',
        fieldname: 'referenceType',
      },
      {
        label: t`Reverted`,
        fieldtype: 'Check',
        fieldname: 'reverted',
      },
    ] as ColumnField[];

    if (!this.reverted) {
      columns = columns.filter((f) => f.fieldname !== 'reverted');
    }

    return columns;
  }
}

function summaryEntry(
  name: number,
  account: string,
  debit: number | null = null,
  credit: number | null = null,
  balance: number | null = null
): LedgerEntry {
  return {
    name,
    account,
    date: null,
    debit,
    credit,
    balance,
    referenceType: '',
    referenceName: '',
    party: '',
    reverted: false,
    reverts: '',
  };
}

function balanceUnits(sum: LedgerSum) {
  return (
    unitsFromParts(sum.debitWhole, sum.debitFrac) -
    unitsFromParts(sum.creditWhole, sum.creditFrac)
  );
}

function totalEntry(name: number, label: string, sum: LedgerSum) {
  return summaryEntry(
    name,
    label,
    unitsToNumber(unitsFromParts(sum.debitWhole, sum.debitFrac)),
    unitsToNumber(unitsFromParts(sum.creditWhole, sum.creditFrac)),
    unitsToNumber(balanceUnits(sum))
  );
}
