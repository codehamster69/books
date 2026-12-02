import { DateTime } from 'luxon';
import type {
  DayBookOptions,
  DayBookPage,
  DayBookVoucher,
} from 'reports/DayBook/types';
import { getVoucherSchemas } from 'reports/DayBook/types';
import { sqlExactSum } from 'utils/exactMoney';
import type DatabaseCore from './core';

export async function getDayBookPage(
  db: DatabaseCore,
  {
    fromDate,
    toDate,
    referenceType,
    page,
    pageSize,
    moneyScale,
  }: DayBookOptions
): Promise<DayBookPage> {
  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    !Number.isSafeInteger(page) ||
    page < 1
  ) {
    throw new Error('Invalid Day Book page');
  }

  const schemas = getVoucherSchemas(db.schemaMap).filter(
    ({ name }) => referenceType === 'All' || name === referenceType
  );
  if (!schemas.length) {
    return { page: 1, count: 0, rows: [] };
  }

  const fromTime = DateTime.fromISO(fromDate).startOf('day').toUTC().toISO();
  const until = DateTime.fromISO(toDate).plus({ days: 1 }).startOf('day');
  const bindings: (string | null)[] = [];
  const vouchers = schemas.map(({ name, fields }) => {
    const hasParty = fields.some(({ fieldname }) => fieldname === 'party');
    const isDatetime = fields.some(
      (field) => field.fieldname === 'date' && field.fieldtype === 'Datetime'
    );
    bindings.push(name, name, fromDate, until.toISODate());
    let date = 'date';
    let range = 'date >= ? and date < ?';
    if (isDatetime) {
      date =
        "case when length(date) = 10 then date else date(date, 'localtime') end";
      range = `((date >= ? and date < ? and length(date) = 10)
             or (date >= ? and date < ? and length(date) > 10))`;
      bindings.push(fromTime, until.toUTC().toISO());
    }
    return `select ${date} as date, ? as referenceType, name as referenceName,
                   ${hasParty ? 'party' : 'null'} as party
            from ?? where submitted = 1 and coalesce(cancelled, 0) = 0
              and ${range}`;
  });
  const source = vouchers.join(' union all ');
  const amounts = ['debit', 'credit']
    .map((column) =>
      sqlExactSum([{ column: `ledger.${column}`, sign: 1 }], column, moneyScale)
    )
    .join(', ');

  return db.knex!.transaction(async (trx) => {
    const [{ count }] = (await trx.raw(
      `select count(*) as count from (${source})`,
      bindings
    )) as { count: number }[];
    const currentPage = Math.min(
      page,
      Math.max(1, Math.ceil(count / pageSize))
    );
    const rows = (await trx.raw(
      `with page as (
        ${source}
        order by date desc, referenceType, referenceName
        limit ? offset ?
      ), totals as (
        select page.date, page.referenceType, page.referenceName,
          coalesce(nullif(page.party, ''), (
            select coalesce(nullif(first.party, ''), first.account)
            from AccountingLedgerEntry first
            where first.referenceType = page.referenceType
              and first.referenceName = page.referenceName and first.reverted = 0
            order by first.rowid limit 1
          ), '') as party,
          ${amounts}
        from page
        left join AccountingLedgerEntry ledger
          on ledger.referenceType = page.referenceType
          and ledger.referenceName = page.referenceName and ledger.reverted = 0
        group by page.date, page.referenceType, page.referenceName, page.party
      )
      select date, referenceType, referenceName, party,
        cast(debitWhole as text) as debitWhole, cast(debitFrac as text) as debitFrac,
        cast(creditWhole as text) as creditWhole, cast(creditFrac as text) as creditFrac
      from totals order by date desc, referenceType, referenceName`,
      [...bindings, pageSize, (currentPage - 1) * pageSize]
    )) as DayBookVoucher[];
    return { page: currentPage, count, rows };
  });
}
