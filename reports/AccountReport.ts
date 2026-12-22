import { Fyo, t } from 'fyo';
import { cloneDeep } from 'lodash';
import { DateTime } from 'luxon';
import { AccountRootType } from 'models/baseModels/Account/types';
import { isCredit } from 'models/helpers';
import { ModelNameEnum } from 'models/types';
import { LedgerReport } from 'reports/LedgerReport';
import {
  Account,
  AccountList,
  AccountListNode,
  AccountNameValueMapMap,
  AccountTree,
  AccountTreeNode,
  BasedOn,
  ColumnField,
  DateRange,
  LedgerEntry,
  Periodicity,
  ReportCell,
  ReportData,
  ReportDrillDown,
  ReportRow,
  Tree,
  TreeNode,
  ValueMap,
} from 'reports/types';
import { Field } from 'schemas/types';
import { getMapFromList } from 'utils';
import { LedgerRangeTotal, QueryFilter } from 'utils/db/types';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromParts,
  unitsToDecimal,
  unitsToNumber,
} from 'utils/exactMoney';

export const ACC_NAME_WIDTH = 2;
export const ACC_BAL_WIDTH = 1.25;

export abstract class AccountReport extends LedgerReport {
  toDate?: string;
  count = 3;
  fromYear?: number;
  toYear?: number;
  consolidateColumns = false;
  hideGroupAmounts = false;
  periodicity: Periodicity = 'Monthly';
  basedOn: BasedOn = 'Until Date';

  _rawData: LedgerEntry[] = [];
  _rangeTotals: LedgerRangeTotal[] = [];
  _dateRanges?: DateRange[];

  accountMap?: Record<string, Account>;

  /**
   * Number of fraction digits money is stored with, read off the store
   * format so that it follows the configured internal precision.
   */
  get moneyScale(): number {
    const store = this.fyo.pesa(0).store;
    const dot = store.indexOf('.');
    return dot === -1 ? DEFAULT_MONEY_SCALE : store.length - dot - 1;
  }

  /**
   * Fetch exact debit and credit totals per account for each date range,
   * grouped in SQL instead of loading every ledger row.
   */
  async _setRangeTotals() {
    if (!this._dateRanges) {
      await this._setDateRanges();
    }

    const ranges = this._dateRanges!.map((dr) => ({
      fromDate: dr.fromDate.toISODate(),
      toDate: dr.toDate.toISODate(),
    }));

    this._rangeTotals = await this.fyo.db.getLedgerTotals(
      ranges,
      this.moneyScale
    );
  }

  /**
   * Yields each fetched total with its date range and exact debit and
   * credit units.
   */
  *_iterateRangeTotals(): Generator<{
    account: string;
    range: DateRange;
    debit: bigint;
    credit: bigint;
  }> {
    const scale = this.moneyScale;
    for (const row of this._rangeTotals) {
      const range = this._dateRanges![row.bucket];
      if (!range) {
        continue;
      }

      yield {
        account: row.account,
        range,
        debit: unitsFromParts(row.debitWhole, row.debitFrac, scale),
        credit: unitsFromParts(row.creditWhole, row.creditFrac, scale),
      };
    }
  }

  formatUnits(units: bigint): string {
    const decimal = unitsToDecimal(units, this.moneyScale);
    return this.fyo.format(this.fyo.pesa(decimal), 'Currency');
  }

  unitsToRawValue(units: bigint): number {
    return unitsToNumber(units, this.moneyScale);
  }

  async setDefaultFilters(): Promise<void> {
    if (this.basedOn === 'Until Date' && !this.toDate) {
      this.toDate = DateTime.now().toISODate();
    }

    if (this.basedOn === 'Fiscal Year' && !this.toYear) {
      const { fromYear, toYear } = await getCurrentFiscalYears(this.fyo);
      this.fromYear = fromYear;
      this.toYear = toYear;
    }

    await this._setDateRanges();
  }

  async _setDateRanges() {
    this._dateRanges = await this._getDateRanges();
  }

  getRootNodes(
    rootType: AccountRootType,
    accountTree: AccountTree
  ): AccountTreeNode[] | undefined {
    const rootNodeList = Object.values(accountTree);
    return rootNodeList.filter((n) => n.rootType === rootType);
  }

  getEmptyRow(): ReportRow {
    const columns = this.getColumns();
    return {
      isEmpty: true,
      cells: columns.map(
        (c) =>
          ({
            value: '',
            rawValue: '',
            width: c.width,
            align: 'left',
          } as ReportCell)
      ),
    };
  }

  getTotalNode(rootNodes: AccountTreeNode[], name: string): AccountListNode {
    const accountTree: Tree = {};
    for (const rootNode of rootNodes) {
      accountTree[rootNode.name] = rootNode;
    }
    const leafNodes = getListOfLeafNodes(accountTree) as AccountTreeNode[];

    const totalMap = leafNodes.reduce((acc, node) => {
      for (const key of this._dateRanges!) {
        const bal = acc.get(key)?.balance ?? 0n;
        const val = node.valueMap?.get(key)?.balance ?? 0n;
        acc.set(key, { balance: bal + val });
      }

      return acc;
    }, new Map() as ValueMap);

    return { name, valueMap: totalMap, level: 0 } as AccountListNode;
  }

  getReportRowsFromAccountList(accountList: AccountList): ReportData {
    return accountList.map((al) => {
      return this.getRowFromAccountListNode(al);
    });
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

    const balanceCells = this._dateRanges!.map((k) => {
      const units = al.valueMap?.get(k)?.balance ?? 0n;
      const rawValue = this.unitsToRawValue(units);
      let value = this.formatUnits(units);
      if (this.hideGroupAmounts && al.isGroup) {
        value = '';
      }

      return {
        rawValue,
        value,
        align: 'right',
        width: ACC_BAL_WIDTH,
      } as ReportCell;
    });

    return {
      cells: [nameCell, balanceCells].flat(),
      level: al.level,
      isGroup: !!al.isGroup,
      folded: false,
      foldedBelow: false,
      drillDown: this.getAccountDrillDown(al),
    } as ReportRow;
  }

  /**
   * A ledger account row opens that account's General Ledger for the
   * report's period, oldest first with an opening balance, so the figure can
   * be traced to its vouchers. Groups fold instead; total rows have no
   * account behind them.
   */
  getAccountDrillDown(al: AccountListNode): ReportDrillDown | undefined {
    if (al.isGroup || !this.accountMap?.[al.name]) {
      return undefined;
    }

    const period = (this._dateRanges ?? []).filter(
      (range) => range.fromDate.year > 1 && range.toDate.year < 9999
    );
    if (!period.length) {
      return undefined;
    }

    const fromDate = DateTime.min(...period.map((r) => r.fromDate));
    const toDate = DateTime.max(...period.map((r) => r.toDate));
    return {
      reportName: 'GeneralLedger',
      filters: {
        account: al.name,
        fromDate: fromDate.toISODate()!,
        // Ranges end the day before toDate; the ledger's toDate is inclusive.
        toDate: toDate.minus({ days: 1 }).toISODate()!,
        groupBy: 'account',
        ascending: true,
        // Balance sheet figures carry history; income and expense are for
        // the period alone.
        showOpening: ['Asset', 'Liability', 'Equity'].includes(
          this.accountMap[al.name].rootType
        ),
        referenceType: 'All',
        // Clear filters left over from an earlier visit to the ledger.
        referenceName: null,
        party: null,
      },
    };
  }

  async _getGroupedByDateRanges(): Promise<AccountNameValueMapMap> {
    const accountValueMap: AccountNameValueMapMap = new Map();
    await this._setAndReturnAccountMap();

    const hasMissingAccount = this._rangeTotals.some(
      (row) => !this.accountMap?.[row.account]
    );
    if (hasMissingAccount) {
      await this._setAndReturnAccountMap(true);
    }

    for (const {
      account,
      range,
      debit,
      credit,
    } of this._iterateRangeTotals()) {
      const valueMap: ValueMap =
        accountValueMap.get(account) ?? (new Map() as ValueMap);
      const rootType = this.accountMap![account]?.rootType;
      const balance = isCredit(rootType) ? credit - debit : debit - credit;
      const total = valueMap.get(range)?.balance ?? 0n;

      valueMap.set(range, { balance: total + balance });
      accountValueMap.set(account, valueMap);
    }

    return accountValueMap;
  }

  async _getAccountTree(rangeGroupedMap: AccountNameValueMapMap) {
    const accountTree = cloneDeep(
      await this._setAndReturnAccountMap()
    ) as AccountTree;

    setPruneFlagOnAccountTreeNodes(accountTree);
    setValueMapOnAccountTreeNodes(accountTree, rangeGroupedMap);
    setChildrenOnAccountTreeNodes(accountTree);
    deleteNonRootAccountTreeNodes(accountTree);
    pruneAccountTree(accountTree);

    return accountTree;
  }

  async _setAndReturnAccountMap(force = false) {
    if (this.accountMap && !force) {
      return this.accountMap;
    }

    const accountList: Account[] = (
      await this.fyo.db.getAllRaw('Account', {
        fields: ['name', 'rootType', 'isGroup', 'parentAccount'],
      })
    ).map((rv) => ({
      name: rv.name as string,
      rootType: rv.rootType as AccountRootType,
      isGroup: Boolean(rv.isGroup),
      parentAccount: rv.parentAccount as string | null,
    }));

    this.accountMap = getMapFromList(accountList, 'name');
    return this.accountMap;
  }

  _getRangeMapKey(entry: LedgerEntry): DateRange | null {
    const entryDate = DateTime.fromISO(
      entry.date!.toISOString().split('T')[0]
    ).toMillis();

    for (const dr of this._dateRanges!) {
      const toDate = dr.toDate.toMillis();
      const fromDate = dr.fromDate.toMillis();

      if (entryDate >= fromDate && entryDate < toDate) {
        return dr;
      }
    }

    return null;
  }

  // Fix arythmetic on dates when adding or substracting months. If the
  // reference date was the last day in month, ensure that the resulting date is
  // also the last day.
  _fixMonthsJump(refDate: DateTime, date: DateTime): DateTime {
    if (refDate.day == refDate.daysInMonth && date.day != date.daysInMonth) {
      return date.set({ day: date.daysInMonth });
    } else {
      return date;
    }
  }

  async _getDateRanges(): Promise<DateRange[]> {
    const endpoints = await this._getFromAndToDates();
    const fromDate = DateTime.fromISO(endpoints.fromDate);
    const toDate = DateTime.fromISO(endpoints.toDate);

    if (this.consolidateColumns) {
      return [
        {
          toDate,
          fromDate,
        },
      ];
    }

    const months: number = monthsMap[this.periodicity];
    const dateRanges: DateRange[] = [
      {
        toDate,
        fromDate: this._fixMonthsJump(toDate, toDate.minus({ months })),
      },
    ];

    let count = this.count ?? 1;
    if (this.basedOn === 'Fiscal Year') {
      const covered = Math.round(toDate.diff(fromDate, 'months').months);
      count = Math.max(1, Math.ceil(covered / months));
    }

    for (let i = 1; i < count; i++) {
      const lastRange = dateRanges.at(-1)!;
      dateRanges.push({
        toDate: lastRange.fromDate,
        fromDate: this._fixMonthsJump(
          toDate,
          lastRange.fromDate.minus({ months })
        ),
      });
    }

    // Newest first, the same order as the columns. Rows read cells in this
    // order, so it must not change after the ranges are set.
    return dateRanges.sort((a, b) => b.toDate.toMillis() - a.toDate.toMillis());
  }

  async _getFromAndToDates() {
    let toDate: string;
    let fromDate: string;

    if (this.basedOn === 'Until Date') {
      toDate = DateTime.fromISO(this.toDate!).plus({ days: 1 }).toISODate();
      const months = monthsMap[this.periodicity] * Math.max(this.count ?? 1, 1);
      fromDate = DateTime.fromISO(this.toDate!).minus({ months }).toISODate();
    } else {
      const fy = await getFiscalEndpoints(
        this.toYear!,
        this.fromYear!,
        this.fyo
      );
      toDate = DateTime.fromISO(fy.toDate).plus({ days: 1 }).toISODate();
      fromDate = fy.fromDate;
    }

    return { fromDate, toDate };
  }

  async _getQueryFilters(): Promise<QueryFilter> {
    const filters: QueryFilter = {};
    const { fromDate, toDate } = await this._getFromAndToDates();

    const dateFilter: string[] = [];
    dateFilter.push('<', toDate);
    dateFilter.push('>=', fromDate);

    filters.date = dateFilter;
    filters.reverted = false;
    return filters;
  }

  getFilters(): Field[] {
    const periodNameMap: Record<Periodicity, string> = {
      Monthly: t`Months`,
      Quarterly: t`Quarters`,
      'Half Yearly': t`Half Years`,
      Yearly: t`Years`,
    };

    const filters = [
      {
        fieldtype: 'Select',
        options: [
          { label: t`Fiscal Year`, value: 'Fiscal Year' },
          { label: t`Until Date`, value: 'Until Date' },
        ],
        label: t`Based On`,
        fieldname: 'basedOn',
      },
      {
        fieldtype: 'Select',
        options: [
          { label: t`Monthly`, value: 'Monthly' },
          { label: t`Quarterly`, value: 'Quarterly' },
          { label: t`Half Yearly`, value: 'Half Yearly' },
          { label: t`Yearly`, value: 'Yearly' },
        ],
        label: t`Periodicity`,
        fieldname: 'periodicity',
      },
      ,
    ] as Field[];

    let dateFilters = [
      {
        fieldtype: 'Int',
        fieldname: 'fromYear',
        placeholder: t`From Year`,
        label: t`From Year`,
        minvalue: 2000,
        required: true,
      },
      {
        fieldtype: 'Int',
        fieldname: 'toYear',
        placeholder: t`To Year`,
        label: t`To Year`,
        minvalue: 2000,
        required: true,
      },
    ] as Field[];

    if (this.basedOn === 'Until Date') {
      dateFilters = [
        {
          fieldtype: 'Date',
          fieldname: 'toDate',
          placeholder: t`To Date`,
          label: t`To Date`,
          required: true,
        },
        {
          fieldtype: 'Int',
          fieldname: 'count',
          minvalue: 1,
          placeholder: t`Number of ${periodNameMap[this.periodicity]}`,
          label: t`Number of ${periodNameMap[this.periodicity]}`,
          required: true,
        },
      ] as Field[];
    }

    return [
      filters,
      dateFilters,
      {
        fieldtype: 'Check',
        label: t`Consolidate Columns`,
        fieldname: 'consolidateColumns',
      } as Field,
      {
        fieldtype: 'Check',
        label: t`Hide Group Amounts`,
        fieldname: 'hideGroupAmounts',
      } as Field,
    ].flat();
  }

  getColumns(): ColumnField[] {
    const columns = [
      {
        label: t`Account`,
        fieldtype: 'Link',
        fieldname: 'account',
        align: 'left',
        width: ACC_NAME_WIDTH,
      },
    ] as ColumnField[];

    // Sort a copy: sorting _dateRanges in place would reorder the cells of
    // rows built afterwards, and remap the SQL bucket indices.
    const dateColumns = [...this._dateRanges!]
      .sort((a, b) => b.toDate.toMillis() - a.toDate.toMillis())
      .map((d) => {
        const toDate = d.toDate.minus({ days: 1 });
        const label = this.fyo.format(toDate.toJSDate(), 'Date');

        return {
          label,
          fieldtype: 'Data',
          fieldname: 'toDate',
          align: 'right',
          width: ACC_BAL_WIDTH,
        } as ColumnField;
      });

    return [columns, dateColumns].flat();
  }

  metaFilters: string[] = ['basedOn'];
}

/**
 * Years in which the current financial year starts and ends. In February
 * 2027 an April to March year started in 2026, not in 2027. A January to
 * December year starts and ends in the same calendar year.
 */
export async function getCurrentFiscalYears(fyo: Fyo, today = DateTime.now()) {
  const { fromDate, toDate } = await getFiscalEndpoints(
    today.year,
    today.year,
    fyo
  );
  const fromYear = today.toISODate() >= fromDate ? today.year : today.year - 1;
  return { fromYear, toYear: toDate < fromDate ? fromYear + 1 : fromYear };
}

export async function getFiscalEndpoints(
  toYear: number,
  fromYear: number,
  fyo: Fyo
) {
  const fys = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'fiscalYearStart'
  )) as Date;
  const fye = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'fiscalYearEnd'
  )) as Date;

  /**
   * Get the month and the day, and
   * prepend with the passed year.
   */

  const fromDate = [
    fromYear,
    (fys.getMonth() + 1).toString().padStart(2, '0'),
    fys.getDate().toString().padStart(2, '0'),
  ].join('-');

  const toDate = [
    toYear,
    (fye.getMonth() + 1).toString().padStart(2, '0'),
    fye.getDate().toString().padStart(2, '0'),
  ].join('-');

  return { fromDate, toDate };
}

const monthsMap: Record<Periodicity, number> = {
  Monthly: 1,
  Quarterly: 3,
  'Half Yearly': 6,
  Yearly: 12,
};

function setPruneFlagOnAccountTreeNodes(accountTree: AccountTree) {
  for (const account of Object.values(accountTree)) {
    account.prune = true;
  }
}

function setValueMapOnAccountTreeNodes(
  accountTree: AccountTree,
  rangeGroupedMap: AccountNameValueMapMap
) {
  for (const name of rangeGroupedMap.keys()) {
    if (!accountTree[name]) {
      continue;
    }

    const valueMap = rangeGroupedMap.get(name)!;
    accountTree[name].valueMap = valueMap;
    accountTree[name].prune = false;

    /**
     * Set the update the parent account values recursively
     * also prevent pruning of the parent accounts.
     */
    let parentAccountName: string | null = accountTree[name].parentAccount;

    while (parentAccountName !== null) {
      parentAccountName = updateParentAccountWithChildValues(
        accountTree,
        parentAccountName,
        valueMap
      );
    }
  }
}

function updateParentAccountWithChildValues(
  accountTree: AccountTree,
  parentAccountName: string,
  valueMap: ValueMap
): string {
  const parentAccount = accountTree[parentAccountName];
  parentAccount.prune = false;
  parentAccount.valueMap ??= new Map();

  for (const key of valueMap.keys()) {
    const value = parentAccount.valueMap.get(key);
    const childValue = valueMap.get(key);
    const map: Record<string, bigint> = {};

    for (const key of Object.keys(childValue!)) {
      map[key] = (value?.[key] ?? 0n) + (childValue?.[key] ?? 0n);
    }
    parentAccount.valueMap.set(key, map);
  }

  return parentAccount.parentAccount!;
}

function setChildrenOnAccountTreeNodes(accountTree: AccountTree) {
  const parentNodes: Set<string> = new Set();

  for (const name of Object.keys(accountTree)) {
    const ac = accountTree[name];
    if (!ac.parentAccount) {
      continue;
    }

    accountTree[ac.parentAccount].children ??= [];
    accountTree[ac.parentAccount].children!.push(ac);

    parentNodes.add(ac.parentAccount);
  }
}

function deleteNonRootAccountTreeNodes(accountTree: AccountTree) {
  for (const name of Object.keys(accountTree)) {
    const ac = accountTree[name];
    if (!ac.parentAccount) {
      continue;
    }

    delete accountTree[name];
  }
}

function pruneAccountTree(accountTree: AccountTree) {
  for (const root of Object.keys(accountTree)) {
    if (accountTree[root].prune) {
      delete accountTree[root];
    }
  }

  for (const root of Object.keys(accountTree)) {
    accountTree[root].children = getPrunedChildren(
      accountTree[root].children ?? []
    );
  }
}

function getPrunedChildren(children: AccountTreeNode[]): AccountTreeNode[] {
  return children.filter((child) => {
    if (child.children?.length) {
      child.children = getPrunedChildren(child.children);
    }

    return !child.prune;
  });
}

export function convertAccountRootNodesToAccountList(
  rootNodes: AccountTreeNode[]
): AccountList {
  if (!rootNodes || rootNodes.length == 0) {
    return [];
  }

  const accountList: AccountList = [];
  for (const rootNode of rootNodes) {
    pushToAccountList(rootNode, accountList, 0);
  }
  return accountList;
}

function pushToAccountList(
  accountTreeNode: AccountTreeNode,
  accountList: AccountList,
  level: number
) {
  accountList.push({
    name: accountTreeNode.name,
    rootType: accountTreeNode.rootType,
    isGroup: accountTreeNode.isGroup,
    parentAccount: accountTreeNode.parentAccount,
    valueMap: accountTreeNode.valueMap,
    level,
  });

  const children = accountTreeNode.children ?? [];
  const childLevel = level + 1;

  for (const childNode of children) {
    pushToAccountList(childNode, accountList, childLevel);
  }
}

function getListOfLeafNodes(tree: Tree): TreeNode[] {
  const nonGroupChildren: TreeNode[] = [];
  for (const node of Object.values(tree)) {
    if (!node) {
      continue;
    }

    const groupChildren = node.children ?? [];

    while (groupChildren.length) {
      const child = groupChildren.shift()!;
      if (!child?.children?.length) {
        nonGroupChildren.push(child);
        continue;
      }

      groupChildren.unshift(...(child.children ?? []));
    }
  }

  return nonGroupChildren;
}
