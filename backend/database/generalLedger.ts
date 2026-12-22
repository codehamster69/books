import type { Knex } from 'knex';
import type {
  LedgerPage,
  LedgerPageOptions,
  LedgerSum,
  RawLedgerEntry,
} from 'reports/types';
import { sqlExactSum } from 'utils/exactMoney';
import type DatabaseCore from './core';

const sumAmounts = ['debit', 'credit']
  .map((column) => sqlExactSum([{ column, sign: 1, absolute: true }], column))
  .join(', ');

export function getGeneralLedgerPage(
  db: DatabaseCore,
  options: LedgerPageOptions
): Promise<LedgerPage> {
  const { filters, groupBy, pageSize, ascending, outputSummary } = options;
  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    !Number.isSafeInteger(options.page) ||
    options.page < 1
  ) {
    throw new Error('Invalid General Ledger page');
  }

  // groupBy becomes a column name in SQL, so only allow known columns
  if (!['none', 'account', 'party', 'referenceName'].includes(groupBy)) {
    throw new Error(`Invalid General Ledger grouping ${String(groupBy)}`);
  }

  return db.knex!.transaction(async (trx) => {
    const filtered = trx('AccountingLedgerEntry');
    db.applyFiltersToBuilder(filtered, filters, 'AccountingLedgerEntry');
    const closing = await filtered
      .clone()
      .select(trx.raw(sumAmounts))
      .count('* as count')
      .first<LedgerSum & { count: number }>();
    const page = Math.min(
      options.page,
      Math.max(1, Math.ceil(closing.count / pageSize))
    );
    const offset = (page - 1) * pageSize;
    const order = ascending ? 'asc' : 'desc';
    // The date/created index includes rowid; it resolves ties on every page.
    const ordered = filtered
      .clone()
      .orderBy(
        ['date', 'created', 'rowid'].map((column) => ({ column, order }))
      );
    const rows = outputSummary
      ? []
      : ((await ordered
          .clone()
          .limit(pageSize)
          .offset(offset)
          .select(
            'name',
            'account',
            'date',
            'debit',
            'credit',
            'referenceType',
            'referenceName',
            'party',
            'reverted',
            'reverts'
          )) as RawLedgerEntry[]);

    // Restrict grouped totals to keys displayed on this page. SQLite's IN
    // excludes NULL, which is a real group (e.g. journal entries without a party).
    const aggregate = async (
      source: Knex.QueryBuilder
    ): Promise<LedgerSum[]> => {
      const sums = trx.from(source.as('entries')).select(trx.raw(sumAmounts));
      if (groupBy !== 'none') {
        void sums.select({ groupKey: groupBy }).groupBy(groupBy);
        if (outputSummary) {
          return (await sums) as LedgerSum[];
        }
        const includesNull = rows.some((row) => row[groupBy] === null);
        const keys = ordered
          .clone()
          .select(groupBy)
          .limit(pageSize)
          .offset(offset);
        void sums.where(function () {
          void this.whereIn(groupBy, keys);
          if (includesNull) {
            void this.orWhereNull(groupBy);
          }
        });
      }
      return (await sums) as LedgerSum[];
    };
    const openings = offset
      ? await aggregate(ordered.clone().limit(offset))
      : [];
    const groupTotals =
      (outputSummary || rows.length) && groupBy !== 'none'
        ? await aggregate(filtered)
        : [];
    return { page, count: closing.count, closing, openings, groupTotals, rows };
  });
}
