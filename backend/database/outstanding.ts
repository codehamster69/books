import { ModelNameEnum } from 'models/types';
import type {
  OutstandingAmounts,
  OutstandingOptions,
  OutstandingPartyTotals,
} from 'reports/Outstanding/types';
import {
  DEFAULT_MONEY_SCALE,
  sqlExactSum,
  unitsFromParts,
  unitsToDecimal,
} from 'utils/exactMoney';
import type DatabaseCore from './core';
import { sqlLocalDay } from 'utils/localDay';

type Bucket = keyof OutstandingAmounts;

interface BalanceRow {
  party: string;
  bucket: Bucket;
  whole: string;
  frac: string;
}

function activeOnDate(alias: string, refType: string) {
  // Dates are stored in UTC and compared as local calendar days.
  // Cancellation retains submitted=true and creates a dated reversal for
  // every ledger entry. Use the first reversal as the cancellation date.
  return `
    ${alias}.submitted = 1
    and date(${alias}.date, 'localtime') <= date(:asOfDate)
    and (
      coalesce(${alias}.cancelled, 0) = 0
      or (
        select min(date(reversal.date, 'localtime'))
        from AccountingLedgerEntry reversal
        where reversal.referenceType = ${refType}
          and reversal.referenceName = ${alias}.name
          and reversal.reverts is not null
      ) > date(:asOfDate)
    )
  `;
}

export async function getOutstanding(
  db: DatabaseCore,
  {
    invoiceType,
    asOfDate,
    party,
    moneyScale = DEFAULT_MONEY_SCALE,
    byBill = false,
  }: OutstandingOptions
): Promise<OutstandingPartyTotals[]> {
  if (
    invoiceType !== ModelNameEnum.SalesInvoice &&
    invoiceType !== ModelNameEnum.PurchaseInvoice
  ) {
    throw new Error('Invalid invoice type for Outstanding report');
  }

  const knex = db.knex!;
  // Live balances of posted invoices are kept in VoucherState (posted rows
  // are immutable); readTable overlays them on the invoice columns.
  const invoiceTable = db.readTable(invoiceType).toQuery();
  // dueDate is not in the schema; older or migrated files may carry it.
  const hasDueDate = await knex.schema.hasColumn(invoiceType, 'dueDate');
  const dueDate = hasDueDate
    ? `coalesce(date(due.dueDate), ${sqlLocalDay('inv.date')})`
    : sqlLocalDay('inv.date');
  const exactSum = sqlExactSum(
    [{ column: 'amount', sign: 1 }],
    'balance',
    moneyScale
  );
  // Regular invoices carry the current outstanding balance, including invoice-
  // level adjustments such as loyalty redemption. Undo later allocations and
  // reapply allocations whose payments were cancelled after the cutoff.
  // Return balances are rebuilt from credit notes, less what they settled on
  // their invoice, and their refunds, because legacy refunds can store
  // either sign in their allocation.
  const rows = (await knex.raw(
    `
    with invoices as (
      select inv.name, inv.party, inv.${
        byBill ? 'name' : 'party'
      } as label, inv.baseGrandTotal, inv.outstandingAmount,
        ltrim(inv.settledAmount, '-+') as settledAmount,
        coalesce(inv.returnAgainst, '') != '' as isReturn,
        case
          when julianday(:asOfDate) - julianday(${dueDate}) <= 30 then 'days0To30'
          when julianday(:asOfDate) - julianday(${dueDate}) <= 60 then 'days31To60'
          when julianday(:asOfDate) - julianday(${dueDate}) <= 90 then 'days61To90'
          else 'days91Plus'
        end as bucket
      from (${invoiceTable}) inv
      ${hasDueDate ? 'join :invoiceType: due on due.name = inv.name' : ''}
      where ${activeOnDate('inv', ':invoiceType')}
        and inv.party is not null
        ${party ? 'and inv.party = :party' : ''}
    ),
    returnSettlements as (
      select ret.returnAgainst, ltrim(ret.settledAmount, '-+') as settled,
        coalesce(ret.cancelled, 0) = 0 as activeNow,
        coalesce((${activeOnDate('ret', ':invoiceType')}), 0) as activeAtCutoff
      from :invoiceType: ret
      where ret.submitted = 1 and coalesce(ret.returnAgainst, '') != ''
        and ret.settledAmount is not null
    ),
    payments as (
      select pay.name, pay.party, pay.paymentType, pay.amount,
        coalesce(pay.cancelled, 0) = 0 as activeNow,
        coalesce((${activeOnDate('pay', "'Payment'")}), 0) as activeAtCutoff
      from Payment pay
      where pay.submitted = 1 and pay.party is not null
        ${party ? 'and pay.party = :party' : ''}
    ),
    paymentReferences as (
      select pay.name as paymentName, pay.party, pay.paymentType, pay.activeNow, pay.activeAtCutoff,
        ref.referenceType, ref.referenceName, ref.amount,
        ltrim(ref.amount, '-+') as absoluteAmount,
        case when substr(ref.amount, 1, 1) = '-' then substr(ref.amount, 2)
          else '-' || ltrim(ref.amount, '+') end as negatedAmount
      from payments pay
      join PaymentFor ref on ref.parent = pay.name
      where pay.activeNow or pay.activeAtCutoff
    ),
    activeAllocations as (
      select ref.paymentName, ref.party, ref.paymentType, ref.absoluteAmount
      from paymentReferences ref
      where ref.activeAtCutoff and (exists (
        select 1 from invoices inv
        where ref.referenceType = :invoiceType
          and ref.referenceName = inv.name and inv.party = ref.party
      ) or exists (
        select 1 from :otherInvoiceType: other
        where ref.referenceType = :otherInvoiceType
          and ref.referenceName = other.name and other.party = ref.party
          and ${activeOnDate('other', ':otherInvoiceType')}
      ))
    ),
    advanceMovements as (
      select name as paymentName, party, '-' || ltrim(amount, '-+') as amount
      from payments where paymentType = :paymentType and activeAtCutoff
      union all
      select paymentName, party, absoluteAmount
      from activeAllocations where paymentType = :paymentType
    ),
    advanceBalances as (
      select paymentName, ${exactSum}
      from advanceMovements group by paymentName
    ),
    movements as (
      select label as party, bucket,
        case when isReturn then '-' || ltrim(baseGrandTotal, '-+')
          else coalesce(outstandingAmount, baseGrandTotal)
        end as amount
      from invoices
      union all
      -- The part of a return that settled its invoice is not a refund due.
      select label, bucket, settledAmount
      from invoices where isReturn and settledAmount is not null
      union all
      -- An invoice's current balance already has its returns' settlements
      -- taken off; undo those posted after the cutoff and redo those
      -- cancelled after it.
      select inv.label, inv.bucket,
        case
          when s.activeNow and not s.activeAtCutoff then s.settled
          when not s.activeNow and s.activeAtCutoff then '-' || s.settled
        end as amount
      from invoices inv
      join returnSettlements s on s.returnAgainst = inv.name
      where not inv.isReturn
      union all
      select inv.label, inv.bucket,
        case
          when inv.isReturn then case when ref.activeAtCutoff then ref.absoluteAmount end
          when inv.outstandingAmount is null then case when ref.activeAtCutoff then ref.negatedAmount end
          when ref.activeNow and not ref.activeAtCutoff then ref.amount
          when not ref.activeNow and ref.activeAtCutoff then ref.negatedAmount
        end as amount
      from invoices inv
      join paymentReferences ref on ref.referenceType = :invoiceType
        and ref.referenceName = inv.name and ref.party = inv.party
      ${
        byBill
          ? ''
          : `union all
      select move.party, 'onAccount', move.amount
      from advanceMovements move
      join advanceBalances balance on balance.paymentName = move.paymentName
      where balance.balanceWhole < 0
        or (balance.balanceWhole = 0 and balance.balanceFrac < 0)`
      }
    ),
    subtotals as (
      select party, bucket, ${exactSum}
      from movements group by party, bucket
    ),
    totals as (
      select party, 'total' as bucket, ${exactSum}
      from movements group by party
    )
    select party, bucket, cast(balanceWhole as text) as whole,
      cast(balanceFrac as text) as frac
    from (
      select * from subtotals
      union all
      select * from totals
    )
    order by party collate nocase, party
    `,
    {
      invoiceType,
      otherInvoiceType:
        invoiceType === ModelNameEnum.SalesInvoice
          ? ModelNameEnum.PurchaseInvoice
          : ModelNameEnum.SalesInvoice,
      asOfDate,
      paymentType:
        invoiceType === ModelNameEnum.SalesInvoice ? 'Receive' : 'Pay',
      ...(party ? { party } : {}),
    }
  )) as BalanceRow[];

  const byParty = new Map<string, OutstandingPartyTotals>();
  for (const { party, bucket, whole, frac } of rows) {
    const units = unitsFromParts(whole, frac, moneyScale);
    if (units === 0n) {
      continue;
    }

    const totals = byParty.get(party) ?? {
      party,
      days0To30: '0',
      days31To60: '0',
      days61To90: '0',
      days91Plus: '0',
      onAccount: '0',
      total: '0',
    };
    totals[bucket] = unitsToDecimal(units, moneyScale);
    byParty.set(party, totals);
  }

  return [...byParty.values()];
}
