import {
  AuditLogVerification,
  Cashflow,
  GroupFigureRow,
  IncomeExpense,
  LedgerRangeTotal,
  LedgerTotalsRange,
  TopExpenses,
  TotalCreditAndDebit,
  TotalOutstanding,
  VoucherItemState,
} from 'utils/db/types';
import {
  DEFAULT_MONEY_SCALE,
  sqlExactSum,
  unitsFromParts,
  unitsToNumber,
} from 'utils/exactMoney';
import { ModelNameEnum } from '../../models/types';
import DatabaseCore from './core';
import { BespokeFunction, FieldValueMap } from './types';
import { DocItem, ReturnDocItem } from 'models/inventory/types';
import { safeParseFloat } from 'utils/index';

import { verifyAuditLog } from './auditLog';
import { getGeneralLedgerPage } from './generalLedger';
import { getLedgerIntegrityIssues } from './ledgerIntegrity';
import { postLedgerEntries } from './postLedgerEntries';
import { getDayBookPage } from './dayBook';
import { getOutstanding } from './outstanding';
import { getStockSummary } from './stockSummary';
import { getBankBookEntries } from './bankBook';
import { dayStart, sqlLocalDay } from 'utils/localDay';

const YEAR_MONTH = `substr(${sqlLocalDay('date')}, 1, 7)`;

export class BespokeQueries {
  [key: string]: BespokeFunction;

  static getGeneralLedgerPage = getGeneralLedgerPage;
  static getLedgerIntegrityIssues = getLedgerIntegrityIssues;
  static postLedgerEntries = postLedgerEntries;
  static getDayBookPage = getDayBookPage;
  static getOutstanding = getOutstanding;
  static getStockSummary = getStockSummary;
  static getBankBookEntries = getBankBookEntries;

  static verifyAuditLog(db: DatabaseCore): Promise<AuditLogVerification> {
    return verifyAuditLog(db.knex!);
  }

  static updateVoucherState(
    db: DatabaseCore,
    schemaName: string,
    name: string,
    values: FieldValueMap,
    items?: VoucherItemState[]
  ): Promise<void> {
    return db.updateVoucherState(schemaName, name, values, items);
  }

  static async getLastInserted(
    db: DatabaseCore,
    schemaName: string
  ): Promise<number> {
    const lastInserted = (await db.knex!.raw(
      'select cast(name as int) as num from ?? order by num desc limit 1',
      [schemaName]
    )) as { num: number }[];

    const num = lastInserted?.[0]?.num;
    if (num === undefined) {
      return 0;
    }
    return num;
  }

  static async getTopExpenses(
    db: DatabaseCore,
    fromDate: string,
    toDate: string
  ) {
    const expenseAccounts = db
      .knex!.select('name')
      .from('Account')
      .where('rootType', 'Expense');

    const topExpenses = await db
      .knex!.select(
        db.knex!.raw(
          sqlExactSum(
            [
              { column: 'debit', sign: 1 },
              { column: 'credit', sign: -1 },
            ],
            'total'
          )
        )
      )
      .select('account')
      .from('AccountingLedgerEntry')
      .where('reverted', false)
      .where('account', 'in', expenseAccounts)
      .whereBetween('date', [dayStart(fromDate), dayStart(toDate)])
      .groupBy('account')
      // ordering only, so a float of the exact parts is fine here
      .orderByRaw('totalWhole + totalFrac / 1e11 desc')
      .limit(5);

    return (topExpenses as ExactRow[]).map((row) => ({
      account: row.account as string,
      total: exactNumber(row, 'total'),
    })) as TopExpenses;
  }

  static async getTotalOutstanding(
    db: DatabaseCore,
    schemaName: string,
    fromDate: string,
    toDate: string
  ) {
    const row = (await db
      .readTable(schemaName)
      .select(
        db.knex!.raw(
          [
            sqlExactSum([{ column: 'baseGrandTotal', sign: 1 }], 'total'),
            sqlExactSum(
              [{ column: 'outstandingAmount', sign: 1 }],
              'outstanding'
            ),
          ].join(', ')
        )
      )
      .where('submitted', true)
      .where('cancelled', false)
      .whereBetween('date', [dayStart(fromDate), dayStart(toDate)])
      .first()) as ExactRow | undefined;

    return {
      total: row ? exactNumber(row, 'total') : 0,
      outstanding: row ? exactNumber(row, 'outstanding') : 0,
    } as TotalOutstanding;
  }

  static async getCashflow(db: DatabaseCore, fromDate: string, toDate: string) {
    const cashAndBankAccounts = db.knex!('Account')
      .select('name')
      .where('accountType', 'in', ['Cash', 'Bank'])
      .andWhere('isGroup', false);
    const dateAsMonthYear = db.knex!.raw(YEAR_MONTH);
    const rows = (await db.knex!('AccountingLedgerEntry')
      .where('reverted', false)
      .select(
        db.knex!.raw(
          [
            sqlExactSum([{ column: 'debit', sign: 1 }], 'inflow'),
            sqlExactSum([{ column: 'credit', sign: 1 }], 'outflow'),
          ].join(', ')
        )
      )
      .select({
        yearmonth: dateAsMonthYear,
      })
      .where('account', 'in', cashAndBankAccounts)
      .whereBetween('date', [dayStart(fromDate), dayStart(toDate)])
      .groupBy(dateAsMonthYear)) as ExactRow[];

    return rows.map((row) => ({
      inflow: exactNumber(row, 'inflow'),
      outflow: exactNumber(row, 'outflow'),
      yearmonth: row.yearmonth as string,
    })) as Cashflow;
  }

  static async getIncomeAndExpenses(
    db: DatabaseCore,
    fromDate: string,
    toDate: string
  ) {
    const creditMinusDebit = sqlExactSum(
      [
        { column: 'credit', sign: 1 },
        { column: 'debit', sign: -1 },
      ],
      'balance'
    );
    const debitMinusCredit = sqlExactSum(
      [
        { column: 'debit', sign: 1 },
        { column: 'credit', sign: -1 },
      ],
      'balance'
    );

    const income = (await db.knex!.raw(
      `
      select ${creditMinusDebit}, ${YEAR_MONTH} as yearmonth
      from AccountingLedgerEntry
      where
        reverted = false and
        date between ? and ? and
        account in (
          select name
          from Account
          where rootType = 'Income'
        )
      group by yearmonth`,
      [dayStart(fromDate), dayStart(toDate)]
    )) as ExactRow[];

    const expense = (await db.knex!.raw(
      `
      select ${debitMinusCredit}, ${YEAR_MONTH} as yearmonth
      from AccountingLedgerEntry
      where
        reverted = false and
        date between ? and ? and
        account in (
          select name
          from Account
          where rootType = 'Expense'
        )
      group by yearmonth`,
      [dayStart(fromDate), dayStart(toDate)]
    )) as ExactRow[];

    const toBalance = (rows: ExactRow[]) =>
      rows.map((row) => ({
        balance: exactNumber(row, 'balance'),
        yearmonth: row.yearmonth as string,
      }));

    return {
      income: toBalance(income),
      expense: toBalance(expense),
    } as IncomeExpense;
  }

  static async getTotalCreditAndDebit(db: DatabaseCore) {
    const rows = (await db.knex!.raw(`
      select
        account,
        ${sqlExactSum([{ column: 'credit', sign: 1 }], 'totalCredit')},
        ${sqlExactSum([{ column: 'debit', sign: 1 }], 'totalDebit')}
      from AccountingLedgerEntry
      group by account
    `)) as ExactRow[];

    return rows.map((row) => ({
      account: row.account as string,
      totalCredit: exactNumber(row, 'totalCredit'),
      totalDebit: exactNumber(row, 'totalDebit'),
    })) as unknown as TotalCreditAndDebit;
  }

  /**
   * Exact debit and credit totals per account for each date range, summed
   * in SQL as integers (see utils/exactMoney.ts). Ranges are half open,
   * [fromDate, toDate), compared as ISO strings like the report filters.
   * Rows outside every range are left out. `bucket` is the range index.
   */
  static async getLedgerTotals(
    db: DatabaseCore,
    ranges: LedgerTotalsRange[],
    scale: number = DEFAULT_MONEY_SCALE
  ): Promise<LedgerRangeTotal[]> {
    if (!ranges.length) {
      return [];
    }

    const cases: string[] = [];
    const bindings: string[] = [];
    ranges = ranges.map(({ fromDate, toDate }) => ({
      fromDate: dayStart(fromDate),
      toDate: dayStart(toDate),
    }));
    ranges.forEach((range, index) => {
      cases.push(`when date >= ? and date < ? then ${index}`);
      bindings.push(range.fromDate, range.toDate);
    });

    const minFrom = ranges.map((r) => r.fromDate).sort()[0];
    const maxTo = ranges
      .map((r) => r.toDate)
      .sort()
      .at(-1)!;

    return (await db.knex!.raw(
      `
      select
        account,
        bucket,
        ${sqlExactSum([{ column: 'debit', sign: 1 }], 'debit', scale)},
        ${sqlExactSum([{ column: 'credit', sign: 1 }], 'credit', scale)}
      from (
        select account, debit, credit, case ${cases.join(' ')} end as bucket
        from AccountingLedgerEntry
        where reverted = false and date >= ? and date < ?
      )
      where bucket is not null
      group by account, bucket
      `,
      [...bindings, minFrom, maxTo]
    )) as LedgerRangeTotal[];
  }

  /**
   * Debit and credit totals per account and calendar month over the whole
   * history, for the Group Accounts figures file, in one pass over the
   * ledger. Entries of parties that have a GSTIN or PAN are also split by
   * party. Shipments carry the customer's name on their stock and cost of
   * goods entries, which are not dealings with that party, so they are
   * never split.
   */
  static async getGroupFigures(
    db: DatabaseCore,
    scale: number = DEFAULT_MONEY_SCALE
  ): Promise<GroupFigureRow[]> {
    const idColumns: string[] = [];
    for (const column of ['gstin', 'pan']) {
      if (await db.knex!.schema.hasColumn(ModelNameEnum.Party, column)) {
        idColumns.push(`trim(coalesce(${column}, '')) <> ''`);
      }
    }

    return (await db.knex!.raw(`
      with identified as (
        select name from Party where ${idColumns.join(' or ') || 'false'}
      )
      select
        account,
        ${YEAR_MONTH} as month,
        case
          when referenceType <> 'Shipment' and party in identified then party
          else ''
        end as dealingWith,
        ${sqlExactSum([{ column: 'debit', sign: 1 }], 'debit', scale)},
        ${sqlExactSum([{ column: 'credit', sign: 1 }], 'credit', scale)}
      from AccountingLedgerEntry
      where reverted = false
      group by account, month, dealingWith
      order by account, month, dealingWith
    `)) as GroupFigureRow[];
  }

  static async getStockQuantity(
    db: DatabaseCore,
    item: string,
    location?: string,
    fromDate?: string,
    toDate?: string,
    batch?: string,
    serialNumbers?: string[]
  ): Promise<number | null> {
    /* eslint-disable @typescript-eslint/no-floating-promises */
    const query = db.knex!(ModelNameEnum.StockLedgerEntry)
      .sum('quantity')
      .where('item', item);

    if (location) {
      query.andWhere('location', location);
    }

    if (batch) {
      query.andWhere('batch', batch);
    }

    if (serialNumbers?.length) {
      query.andWhere('serialNumber', 'in', serialNumbers);
    }

    if (fromDate) {
      query.andWhereRaw('datetime(date) > datetime(?)', [fromDate]);
    }

    if (toDate) {
      query.andWhereRaw('datetime(date) < datetime(?)', [toDate]);
    }

    const value = (await query) as Record<string, number | null>[];
    if (!value.length) {
      return null;
    }

    return value[0][Object.keys(value[0])[0]];
  }

  static async getReturnBalanceItemsQty(
    db: DatabaseCore,
    schemaName: ModelNameEnum,
    docName: string
  ): Promise<Record<string, ReturnDocItem> | undefined> {
    const returnDocNames = (
      await db.knex!(schemaName)
        .select('name')
        .where('returnAgainst', docName)
        .andWhere('submitted', true)
        .andWhere('cancelled', false)
    ).map((i: { name: string }) => i.name);

    if (!returnDocNames.length) {
      return;
    }

    const returnedItemsQuery = db.knex!(`${schemaName}Item`)
      .sum({ quantity: 'quantity' })
      .whereIn('parent', returnDocNames);

    const docItemsQuery = db.knex!(`${schemaName}Item`)
      .where('parent', docName)
      .sum({ quantity: 'quantity' });

    if (
      [ModelNameEnum.SalesInvoice, ModelNameEnum.PurchaseInvoice].includes(
        schemaName
      )
    ) {
      returnedItemsQuery.select('item', 'batch').groupBy('item', 'batch');
      docItemsQuery.select('name', 'item', 'batch').groupBy('item', 'batch');
    }

    if (
      [ModelNameEnum.Shipment, ModelNameEnum.PurchaseReceipt].includes(
        schemaName
      )
    ) {
      returnedItemsQuery
        .select('item', 'batch', 'serialNumber')
        .groupBy('item', 'batch', 'serialNumber');
      docItemsQuery
        .select('name', 'item', 'batch', 'serialNumber')
        .groupBy('item', 'batch', 'serialNumber');
    }

    const returnedItems = (await returnedItemsQuery) as DocItem[];
    if (!returnedItems.length) {
      return;
    }
    const docItems = (await docItemsQuery) as DocItem[];

    const docItemsMap = BespokeQueries.#getDocItemMap(docItems);
    const returnedItemsMap = BespokeQueries.#getDocItemMap(returnedItems);

    const returnBalanceItems = BespokeQueries.#getReturnBalanceItemQtyMap(
      docItemsMap,
      returnedItemsMap
    );
    return returnBalanceItems;
  }

  static #getDocItemMap(docItems: DocItem[]): Record<string, ReturnDocItem> {
    const docItemsMap: Record<string, ReturnDocItem> = {};
    const batchesMap:
      | Record<
          string,
          { quantity: number; serialNumbers?: string[] | undefined }
        >
      | undefined = {};

    for (const item of docItems) {
      if (!!docItemsMap[item.item]) {
        if (item.batch) {
          let serialNumbers: string[] | undefined;

          if (!docItemsMap[item.item].batches![item.batch]) {
            docItemsMap[item.item].batches![item.batch] = {
              quantity: item.quantity,
              serialNumbers,
            };
          } else {
            docItemsMap[item.item].batches![item.batch] = {
              quantity: (docItemsMap[item.item].batches![item.batch].quantity +=
                item.quantity),
              serialNumbers,
            };
          }
        } else {
          docItemsMap[item.item].quantity += item.quantity;
        }

        if (item.serialNumber) {
          const serialNumbers: string[] = [];

          if (docItemsMap[item.item].serialNumbers) {
            serialNumbers.push(...(docItemsMap[item.item].serialNumbers ?? []));
          }

          serialNumbers.push(...item.serialNumber.split('\n'));
          docItemsMap[item.item].serialNumbers = serialNumbers;
        }
        continue;
      }

      if (item.batch) {
        let serialNumbers: string[] | undefined = undefined;
        if (item.serialNumber) {
          serialNumbers = item.serialNumber.split('\n');
        }

        batchesMap[item.batch] = {
          serialNumbers,
          quantity: item.quantity,
        };
      }

      let serialNumbers: string[] | undefined = undefined;

      if (!item.batch && item.serialNumber) {
        serialNumbers = item.serialNumber.split('\n');
      }

      docItemsMap[item.item] = {
        serialNumbers,
        batches: batchesMap,
        quantity: item.quantity,
      };
    }
    return docItemsMap;
  }

  static #getReturnBalanceItemQtyMap(
    docItemsMap: Record<string, ReturnDocItem>,
    returnedItemsMap: Record<string, ReturnDocItem>
  ): Record<string, ReturnDocItem> {
    const returnBalanceItems: Record<string, ReturnDocItem> | undefined = {};
    const balanceBatchQtyMap:
      | Record<
          string,
          { quantity: number; serialNumbers: string[] | undefined }
        >
      | undefined = {};

    for (const row in docItemsMap) {
      const balanceSerialNumbersMap: string[] | undefined = [];
      let balanceQty = safeParseFloat(-docItemsMap[row].quantity);
      const docItem = docItemsMap[row];
      const returnedDocItem = returnedItemsMap[row];
      const docItemHasBatch = !!Object.keys(docItem.batches ?? {}).length;

      if (returnedItemsMap) {
        for (const item in returnedItemsMap) {
          if (docItemHasBatch && item !== row) {
            continue;
          }

          balanceQty = -(
            Math.abs(balanceQty) + returnedItemsMap[item].quantity
          );

          const returnedItem = returnedItemsMap[item];

          if (docItem.serialNumbers && returnedItem.serialNumbers) {
            for (const serialNumber of docItem.serialNumbers) {
              if (!returnedItem.serialNumbers.includes(serialNumber)) {
                balanceSerialNumbersMap.push(serialNumber);
              }
            }
          }
        }
      }

      if (docItemHasBatch && docItem.batches) {
        for (const batch in docItem.batches) {
          const docItemSerialNumbers = docItem.batches[batch].serialNumbers;
          const itemSerialNumbers = docItem.batches[batch].serialNumbers;
          let balanceSerialNumbers: string[] | undefined;

          if (docItemSerialNumbers && itemSerialNumbers) {
            balanceSerialNumbers = docItemSerialNumbers.filter(
              (serialNumber: string) =>
                itemSerialNumbers.indexOf(serialNumber) == -1
            );
          }

          const ItemQty = Math.abs(docItem.batches[batch].quantity);
          let balanceQty = safeParseFloat(-ItemQty);

          if (!returnedDocItem || !returnedDocItem?.batches) {
            continue;
          }

          const returnedItem = returnedDocItem?.batches[batch];

          if (!returnedItem) {
            balanceBatchQtyMap[batch] = {
              quantity: balanceQty,
              serialNumbers: balanceSerialNumbers,
            };
            continue;
          }

          balanceQty = -(
            Math.abs(safeParseFloat(-ItemQty)) -
            Math.abs(returnedDocItem.batches[batch].quantity)
          );

          balanceBatchQtyMap[batch] = {
            quantity: balanceQty,
            serialNumbers: balanceSerialNumbers,
          };
        }
      }

      returnBalanceItems[row] = {
        quantity: balanceQty,
        batches: balanceBatchQtyMap,
        serialNumbers: balanceSerialNumbersMap,
      };
    }

    return returnBalanceItems;
  }

  static async getPOSTransactedAmount(
    db: DatabaseCore,
    fromDate: Date,
    toDate: Date,
    lastShiftClosingDate?: Date
  ): Promise<Record<string, number> | undefined> {
    const invoicesQuery = db.knex!(ModelNameEnum.SalesInvoice)
      .select('name', 'returnAgainst')
      .where('isPOS', true)
      .andWhereBetween('date', [fromDate.toISOString(), toDate.toISOString()]);

    if (lastShiftClosingDate) {
      invoicesQuery.andWhere(
        'created',
        '>',
        lastShiftClosingDate.toISOString()
      );
    }

    const invoices = (await invoicesQuery) as {
      name: string;
      returnAgainst: string | null;
    }[];

    if (!invoices.length) {
      return;
    }

    const sinvNames = invoices.map((row) => row.name);
    const invoiceSignMap = invoices.reduce<Record<string, number>>(
      (map, inv) => {
        map[inv.name] = inv.returnAgainst ? -1 : 1;
        return map;
      },
      {}
    );

    const paymentEntryNames: string[] = (
      await db.knex!(ModelNameEnum.PaymentFor)
        .select('parent', 'referenceName')
        .whereIn('referenceName', sinvNames)
    ).map((doc: { parent: string }) => doc.parent);

    if (!paymentEntryNames.length) {
      return;
    }

    const groupedAmounts = (await db.knex!(ModelNameEnum.Payment)
      .select('paymentMethod', 'name')
      .whereIn('name', paymentEntryNames)
      .groupBy('paymentMethod', 'name')
      .sum({ amount: 'amount' })) as {
      paymentMethod: string;
      name: string;
      amount: number;
    }[];

    const transactedAmounts: Record<string, number> = {};

    for (const row of groupedAmounts) {
      const paymentRefs = (await db.knex!(ModelNameEnum.PaymentFor)
        .select('referenceName')
        .where('parent', row.name)) as { referenceName: string }[];

      for (const ref of paymentRefs) {
        const sign = invoiceSignMap[ref.referenceName] ?? 1;
        const signedAmount = Number(row.amount) * sign;

        transactedAmounts[row.paymentMethod] =
          (transactedAmounts[row.paymentMethod] ?? 0) + signedAmount;
      }
    }

    return transactedAmounts;
  }
}

type ExactRow = Record<string, string | number | null>;

/** Exact SQL sum to a number for charts; the only float conversion. */
function exactNumber(row: ExactRow, alias: string): number {
  const units = unitsFromParts(
    row[`${alias}Whole`] as number | null,
    row[`${alias}Frac`] as number | null
  );
  return unitsToNumber(units);
}
