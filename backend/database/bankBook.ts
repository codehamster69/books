import type {
  BankBookEntry,
  BankBookOptions,
} from 'reports/BankReconciliation/types';
import {
  DEFAULT_MONEY_SCALE,
  sqlExactSum,
  unitsFromParts,
  unitsToDecimal,
} from 'utils/exactMoney';
import type DatabaseCore from './core';

const ledgerDate =
  "case when length(ledger.date) = 10 then ledger.date else date(ledger.date, 'localtime') end";

/**
 * Vouchers that moved money in or out of one bank account, one row per
 * voucher with its exact net amount (debit minus credit, so receipts are
 * positive). Cancelled vouchers are left out: their ledger rows are marked
 * reverted. `clearedOn` is the bank date of the statement line the voucher
 * was matched to, or else a clearance date typed on the payment.
 */
export async function getBankBookEntries(
  db: DatabaseCore,
  { account, fromDate, toDate }: BankBookOptions
): Promise<BankBookEntry[]> {
  const knex = db.knex!;
  const net = sqlExactSum(
    [
      { column: 'ledger.debit', sign: 1 },
      { column: 'ledger.credit', sign: -1 },
    ],
    'amount',
    DEFAULT_MONEY_SCALE
  );
  const hasStatements = await knex.schema.hasTable('BankStatementLine');
  const cleared = hasStatements
    ? `(select min(line.date) from BankStatementLine line
        join BankStatement statement on statement.name = line.parent
        where line.matchedType = book.referenceType
          and line.matchedName = book.referenceName
          and statement.account = :account)`
    : 'null';

  const rows = (await knex.raw(
    `
    with book as (
      select ledger.referenceType, ledger.referenceName,
        min(${ledgerDate}) as date,
        max(nullif(ledger.party, '')) as party,
        ${net}
      from AccountingLedgerEntry ledger
      where ledger.account = :account
        and coalesce(ledger.reverted, 0) = 0
        and ledger.reverts is null
        and ${ledgerDate} <= :toDate
        ${fromDate ? `and ${ledgerDate} >= :fromDate` : ''}
      group by ledger.referenceType, ledger.referenceName
    )
    select book.referenceType, book.referenceName, book.date,
      coalesce(book.party, pay.party, '') as party,
      coalesce(pay.referenceId, je.referenceNumber, '') as reference,
      cast(book.amountWhole as text) as whole,
      cast(book.amountFrac as text) as frac,
      coalesce(${cleared}, date(pay.clearanceDate)) as clearedOn
    from book
    left join Payment pay
      on book.referenceType = 'Payment' and pay.name = book.referenceName
    left join JournalEntry je
      on book.referenceType = 'JournalEntry' and je.name = book.referenceName
    where book.amountWhole != 0 or book.amountFrac != 0
    order by book.date, book.referenceType, book.referenceName
    `,
    { account, toDate, ...(fromDate ? { fromDate } : {}) }
  )) as {
    referenceType: string;
    referenceName: string;
    date: string;
    party: string;
    reference: string;
    whole: string;
    frac: string;
    clearedOn: string | null;
  }[];

  return rows.map(({ whole, frac, clearedOn, ...row }) => ({
    ...row,
    amount: unitsToDecimal(unitsFromParts(whole, frac)),
    clearedOn: clearedOn ?? undefined,
  }));
}
