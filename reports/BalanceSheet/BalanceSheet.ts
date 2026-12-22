import { t } from 'fyo';
import {
  AccountRootType,
  AccountRootTypeEnum,
} from 'models/baseModels/Account/types';
import {
  AccountReport,
  convertAccountRootNodesToAccountList,
} from 'reports/AccountReport';
import {
  AccountNameValueMapMap,
  AccountTree,
  AccountTreeNode,
  ReportData,
  RootTypeRow,
  ValueMap,
} from 'reports/types';
import { isCredit } from 'models/helpers';
import { unitsFromParts } from 'utils/exactMoney';
import { getMapFromList } from 'utils';

export class BalanceSheet extends AccountReport {
  static get title(): string {
    return t`Balance Sheet`;
  }

  static reportName = 'balance-sheet';
  loading = false;

  get rootTypes(): AccountRootType[] {
    return [
      AccountRootTypeEnum.Asset,
      AccountRootTypeEnum.Liability,
      AccountRootTypeEnum.Equity,
    ];
  }

  async setReportData(filter?: string, force?: boolean) {
    this.loading = true;
    if (force || filter !== 'hideGroupAmounts') {
      await this._setDateRanges();
      await this._setRangeTotals();
    }

    const rangeGroupedMap = await this._getCumulativeMap();
    const profitMap = this._getProfitMap(rangeGroupedMap);
    const accountTree = await this._getAccountTree(rangeGroupedMap);

    for (const name of Object.keys(accountTree)) {
      const { rootType } = accountTree[name];
      if (this.rootTypes.includes(rootType)) {
        continue;
      }

      delete accountTree[name];
    }

    this._addProfitNode(accountTree, profitMap);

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
      .filter((row) => !!row.rootNodes.length);

    this.reportData = this.getReportDataFromRows(
      getMapFromList(rootTypeRows, 'rootType')
    );
    this.loading = false;
  }

  /**
   * A balance sheet shows balances as at each column's date, so every
   * column adds up all entries before it: the movements in the column's
   * own period, in older columns' periods, and before the oldest column.
   */
  async _getCumulativeMap(): Promise<AccountNameValueMapMap> {
    const movements = await this._getGroupedByDateRanges();
    const ranges = [...this._dateRanges!].sort(
      (a, b) => a.toDate.toMillis() - b.toDate.toMillis()
    );

    const opening = await this.fyo.db.getLedgerTotals(
      [{ fromDate: '0001-01-01', toDate: ranges[0].fromDate.toISODate()! }],
      this.moneyScale
    );

    const openingMap = new Map<string, bigint>();
    for (const row of opening) {
      const debit = unitsFromParts(
        row.debitWhole,
        row.debitFrac,
        this.moneyScale
      );
      const credit = unitsFromParts(
        row.creditWhole,
        row.creditFrac,
        this.moneyScale
      );
      const rootType = this.accountMap?.[row.account]?.rootType;
      const balance =
        rootType && isCredit(rootType) ? credit - debit : debit - credit;
      openingMap.set(
        row.account,
        (openingMap.get(row.account) ?? 0n) + balance
      );
    }

    const accounts = new Set([...movements.keys(), ...openingMap.keys()]);
    const cumulative: AccountNameValueMapMap = new Map();
    for (const account of accounts) {
      const valueMap: ValueMap = new Map();
      let running = openingMap.get(account) ?? 0n;
      for (const range of ranges) {
        running += movements.get(account)?.get(range)?.balance ?? 0n;
        valueMap.set(range, { balance: running });
      }

      cumulative.set(account, valueMap);
    }

    return cumulative;
  }

  /**
   * Profit or loss not yet closed to a capital account: income less
   * expense up to each column's date. Without it the sheet doesn't balance.
   */
  _getProfitMap(cumulative: AccountNameValueMapMap): ValueMap {
    const profitMap: ValueMap = new Map();
    for (const range of this._dateRanges!) {
      profitMap.set(range, { balance: 0n });
    }

    for (const [account, valueMap] of cumulative) {
      const rootType = this.accountMap?.[account]?.rootType;
      if (
        rootType !== AccountRootTypeEnum.Income &&
        rootType !== AccountRootTypeEnum.Expense
      ) {
        continue;
      }

      const sign = rootType === AccountRootTypeEnum.Income ? 1n : -1n;
      for (const [range, { balance }] of valueMap) {
        const total = profitMap.get(range)!.balance;
        profitMap.set(range, { balance: total + sign * balance });
      }
    }

    return profitMap;
  }

  _addProfitNode(accountTree: AccountTree, profitMap: ValueMap) {
    const hasProfit = [...profitMap.values()].some((v) => v.balance !== 0n);
    if (!hasProfit) {
      return;
    }

    const profitNode: AccountTreeNode = {
      name: t`Profit and Loss`,
      rootType: AccountRootTypeEnum.Equity,
      isGroup: false,
      parentAccount: null,
      valueMap: profitMap,
    };

    let equityRoot = Object.values(accountTree).find(
      (node) => node.rootType === AccountRootTypeEnum.Equity
    );
    if (!equityRoot) {
      equityRoot = {
        name: t`Equity`,
        rootType: AccountRootTypeEnum.Equity,
        isGroup: true,
        parentAccount: null,
        valueMap: new Map(),
        children: [],
      };
      accountTree[equityRoot.name] = equityRoot;
    }

    profitNode.parentAccount = equityRoot.name;
    equityRoot.children = [...(equityRoot.children ?? []), profitNode];
    const rootValues: ValueMap = equityRoot.valueMap ?? (new Map() as ValueMap);
    for (const [range, { balance }] of profitMap) {
      const current = rootValues.get(range)?.balance ?? 0n;
      rootValues.set(range, { balance: current + balance });
    }
    equityRoot.valueMap = rootValues;
  }

  getReportDataFromRows(
    rootTypeRows: Record<AccountRootType, RootTypeRow | undefined>
  ): ReportData {
    const typeNameList = [
      {
        rootType: AccountRootTypeEnum.Asset,
        totalName: t`Total Asset (Debit)`,
      },
      {
        rootType: AccountRootTypeEnum.Liability,
        totalName: t`Total Liability (Credit)`,
      },
      {
        rootType: AccountRootTypeEnum.Equity,
        totalName: t`Total Equity (Credit)`,
      },
    ];

    const reportData: ReportData = [];
    const emptyRow = this.getEmptyRow();
    for (const { rootType, totalName } of typeNameList) {
      const row = rootTypeRows[rootType];
      if (!row) {
        continue;
      }

      reportData.push(...row.rows);

      if (row.rootNodes.length) {
        const totalNode = this.getTotalNode(row.rootNodes, totalName);
        const totalRow = this.getRowFromAccountListNode(totalNode);
        reportData.push(totalRow);
      }

      reportData.push(emptyRow);
    }

    if (reportData.at(-1)?.isEmpty) {
      reportData.pop();
    }

    return reportData;
  }
}
