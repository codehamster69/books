import { t } from 'fyo';
import { DateTime } from 'luxon';
import {
  AccountRootType,
  AccountRootTypeEnum,
} from 'models/baseModels/Account/types';
import {
  AccountReport,
  ACC_BAL_WIDTH,
  ACC_NAME_WIDTH,
  convertAccountRootNodesToAccountList,
  getCurrentFiscalYears,
  getFiscalEndpoints,
} from 'reports/AccountReport';
import {
  Account,
  AccountListNode,
  AccountNameValueMapMap,
  ColumnField,
  DateRange,
  LedgerEntry,
  ReportCell,
  ReportData,
  ReportRow,
  RootTypeRow,
  ValueMap,
} from 'reports/types';
import { Field } from 'schemas/types';
import { QueryFilter } from 'utils/db/types';

export class TrialBalance extends AccountReport {
  static get title(): string {
    return t`Trial Balance`;
  }

  static reportName = 'trial-balance';

  fromDate?: string;
  toDate?: string;
  hideGroupAmounts = false;
  loading = false;

  _rawData: LedgerEntry[] = [];
  _dateRanges?: DateRange[];

  accountMap?: Record<string, Account>;

  get rootTypes(): AccountRootType[] {
    return [
      AccountRootTypeEnum.Asset,
      AccountRootTypeEnum.Liability,
      AccountRootTypeEnum.Income,
      AccountRootTypeEnum.Expense,
      AccountRootTypeEnum.Equity,
    ];
  }

  async setReportData(filter?: string, force?: boolean) {
    this.loading = true;
    if (force || filter !== 'hideGroupAmounts') {
      await this._setDateRanges();
      await this._setRangeTotals();
    }

    const rangeGroupedMap = await this._getGroupedByDateRanges();
    const accountTree = await this._getAccountTree(rangeGroupedMap);

    const rootTypeRows: RootTypeRow[] = this.rootTypes
      .map((rootType) => {
        const rootNodes = this.getRootNodes(rootType, accountTree)!;
        const rootList = convertAccountRootNodesToAccountList(rootNodes);
        return {
          rootType,
          rootNodes,
          rows: this.getReportRowsFromAccountList(rootList),
        };
      })
      .filter((row) => !!(row.rootNodes && row.rootNodes.length));

    this.reportData = await this.getReportDataFromRows(rootTypeRows);
    this.loading = false;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async getReportDataFromRows(
    rootTypeRows: RootTypeRow[]
  ): Promise<ReportData> {
    const reportData = rootTypeRows.reduce((reportData, r) => {
      reportData.push(...r.rows);
      reportData.push(this.getEmptyRow());
      return reportData;
    }, [] as ReportData);

    reportData.pop();

    return reportData;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async _getGroupedByDateRanges(): Promise<AccountNameValueMapMap> {
    const accountValueMap: AccountNameValueMapMap = new Map();

    for (const {
      account,
      range,
      debit,
      credit,
    } of this._iterateRangeTotals()) {
      const valueMap: ValueMap =
        accountValueMap.get(account) ?? (new Map() as ValueMap);
      const map = valueMap.get(range);

      valueMap.set(range, {
        credit: (map?.credit ?? 0n) + credit,
        debit: (map?.debit ?? 0n) + debit,
      });
      accountValueMap.set(account, valueMap);
    }

    return accountValueMap;
  }

  async _getDateRanges(): Promise<DateRange[]> {
    if (!this.toDate || !this.fromDate) {
      await this.setDefaultFilters();
    }

    // Ranges are half-open [from, to), so the period runs to the day
    // after "To Date" to include entries made on that day.
    const toDate = DateTime.fromISO(this.toDate!).plus({ days: 1 });
    const fromDate = DateTime.fromISO(this.fromDate!);

    return [
      {
        fromDate: DateTime.fromISO('0001-01-01'),
        toDate: fromDate,
      },
      { fromDate, toDate },
    ];
  }

  getRowFromAccountListNode(al: AccountListNode) {
    const nameCell = {
      value: al.name,
      rawValue: al.name,
      align: 'left',
      width: ACC_NAME_WIDTH,
      bold: !al.level,
      indent: al.level ?? 0,
    } as ReportCell;

    const [openingRange, periodRange] = this._dateRanges!;
    const opening = al.valueMap?.get(openingRange);
    const period = al.valueMap?.get(periodRange);

    // Opening and closing are balances, shown on one side (as Tally does);
    // the period columns are the debit and credit totals.
    const openingNet = (opening?.debit ?? 0n) - (opening?.credit ?? 0n);
    const periodDebit = period?.debit ?? 0n;
    const periodCredit = period?.credit ?? 0n;
    const closingNet = openingNet + periodDebit - periodCredit;

    const hide = this.hideGroupAmounts && al.isGroup;
    const cell = (units: bigint) =>
      ({
        rawValue: this.unitsToRawValue(units),
        value: hide ? '' : this.formatUnits(units),
        align: 'right',
        width: ACC_BAL_WIDTH,
      } as ReportCell);

    const balanceCells = [
      ...splitBalance(openingNet),
      periodDebit,
      periodCredit,
      ...splitBalance(closingNet),
    ].map(cell);

    return {
      cells: [nameCell, balanceCells].flat(2),
      level: al.level,
      isGroup: !!al.isGroup,
      folded: false,
      foldedBelow: false,
      drillDown: this.getAccountDrillDown(al),
    } as ReportRow;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async _getQueryFilters(): Promise<QueryFilter> {
    const filters: QueryFilter = {};
    filters.reverted = false;
    return filters;
  }

  async setDefaultFilters(): Promise<void> {
    if (!this.toDate || !this.fromDate) {
      const { fromYear, toYear } = await getCurrentFiscalYears(this.fyo);
      const endpoints = await getFiscalEndpoints(toYear, fromYear, this.fyo);

      this.fromDate = endpoints.fromDate;
      this.toDate = endpoints.toDate;
    }

    await this._setDateRanges();
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'fromDate',
        placeholder: t`From Date`,
        label: t`From Date`,
        required: true,
      },
      {
        fieldtype: 'Date',
        fieldname: 'toDate',
        placeholder: t`To Date`,
        label: t`To Date`,
        required: true,
      },
      {
        fieldtype: 'Check',
        label: t`Hide Group Amounts`,
        fieldname: 'hideGroupAmounts',
      } as Field,
    ] as Field[];
  }

  getColumns(): ColumnField[] {
    return [
      {
        label: t`Account`,
        fieldtype: 'Link',
        fieldname: 'account',
        align: 'left',
        width: ACC_NAME_WIDTH,
      },
      {
        label: t`Opening (Dr)`,
        fieldtype: 'Data',
        fieldname: 'openingDebit',
        align: 'right',
        width: ACC_BAL_WIDTH,
      },
      {
        label: t`Opening (Cr)`,
        fieldtype: 'Data',
        fieldname: 'openingCredit',
        align: 'right',
        width: ACC_BAL_WIDTH,
      },
      {
        label: t`Debit`,
        fieldtype: 'Data',
        fieldname: 'debit',
        align: 'right',
        width: ACC_BAL_WIDTH,
      },
      {
        label: t`Credit`,
        fieldtype: 'Data',
        fieldname: 'credit',
        align: 'right',
        width: ACC_BAL_WIDTH,
      },
      {
        label: t`Closing (Dr)`,
        fieldtype: 'Data',
        fieldname: 'closingDebit',
        align: 'right',
        width: ACC_BAL_WIDTH,
      },
      {
        label: t`Closing (Cr)`,
        fieldtype: 'Data',
        fieldname: 'closingCredit',
        align: 'right',
        width: ACC_BAL_WIDTH,
      },
    ] as ColumnField[];
  }
}

/** A net Dr - Cr balance as [debit, credit], one of them zero. */
export function splitBalance(net: bigint): [bigint, bigint] {
  return net >= 0n ? [net, 0n] : [0n, -net];
}
