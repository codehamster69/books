import { ModelNameEnum } from 'models/types';
import {
  DEFAULT_MONEY_SCALE,
  sqlExactSum,
  sqlMoneyParts,
} from 'utils/exactMoney';
import type DatabaseCore from './core';

export interface LedgerIntegrityIssue {
  kind:
    | 'unbalanced'
    | 'missing-reference'
    | 'unreversed-cancellation'
    | 'missing-entries';
  referenceType: string | null;
  referenceName: string | null;
  entryName: string | null;
}

// Doctypes whose getPosting() writes ledger rows on submit. Invoices, payments
// and stock transfers write rows even when every amount is zero, so a missing
// voucher is always a problem. A journal entry skips zero lines, so one with
// only zero lines legitimately has no rows. SalesQuote and StockMovement do
// not post.
const POSTING_DOCTYPES = [
  ModelNameEnum.SalesInvoice,
  ModelNameEnum.PurchaseInvoice,
  ModelNameEnum.Payment,
  ModelNameEnum.JournalEntry,
  ModelNameEnum.Shipment,
  ModelNameEnum.PurchaseReceipt,
];

export function getLedgerIntegrityIssues(
  db: DatabaseCore,
  scale = DEFAULT_MONEY_SCALE
): Promise<LedgerIntegrityIssue[]> {
  const referenceTypes = Object.entries(db.schemaMap)
    .filter(([, schema]) => schema?.isSubmittable && !schema.isSingle)
    .map(([name]) => name);
  // The schema map supplies identifiers. Ledger values only select a case.
  const cancelled = referenceTypes.length
    ? `CASE refs.referenceType ${referenceTypes
        .map(
          () =>
            'WHEN ? THEN (SELECT coalesce(cancelled, 0) FROM ?? WHERE name = refs.referenceName)'
        )
        .join(' ')} END`
    : 'NULL';
  const balances = [
    ['debit', 'credit', 'balance'],
    ['activeDebit', 'activeCredit', 'activeBalance'],
  ]
    .map(([debit, credit, alias]) =>
      sqlExactSum(
        [
          { column: debit, sign: 1 },
          { column: credit, sign: -1 },
        ],
        alias,
        scale
      )
    )
    .join(', ');

  const postingTypes = POSTING_DOCTYPES.filter(
    (name) => db.schemaMap[name]?.isSubmittable
  );
  const hasNonZeroLine = (() => {
    const debit = sqlMoneyParts('line.debit', scale);
    const credit = sqlMoneyParts('line.credit', scale);
    return `AND EXISTS (
          SELECT 1 FROM JournalEntryAccount AS line
          WHERE line.parent = voucher.name AND (
            ${debit.whole} <> 0 OR ${debit.frac} <> 0 OR
            ${credit.whole} <> 0 OR ${credit.frac} <> 0
          )
        )`;
  })();
  // One NOT EXISTS probe per posting doctype, in the same statement.
  const unposted = postingTypes
    .map(
      (name) => `
    UNION ALL
    SELECT 'missing-entries', ? AS referenceType, voucher.name, NULL
    FROM ?? AS voucher
    WHERE voucher.submitted = 1 AND coalesce(voucher.cancelled, 0) = 0
      ${name === ModelNameEnum.JournalEntry ? hasNonZeroLine : ''}
      AND NOT EXISTS (
        SELECT 1 FROM AccountingLedgerEntry AS posted
        WHERE posted.referenceType = ? AND posted.referenceName = voucher.name
      )`
    )
    .join('');

  return db.knex!.raw<LedgerIntegrityIssue[]>(
    `WITH reference_totals AS (
      SELECT referenceType, referenceName, ${balances}
      FROM (
        SELECT referenceType, referenceName, debit, credit,
          CASE WHEN coalesce(reverted, 0) = 0 THEN debit END AS activeDebit,
          CASE WHEN coalesce(reverted, 0) = 0 THEN credit END AS activeCredit
        FROM AccountingLedgerEntry
      )
      GROUP BY referenceType, referenceName
    ), reference_status AS (
      SELECT refs.*, ${cancelled} AS cancelled
      FROM reference_totals AS refs
    )
    SELECT 'unbalanced' AS kind, referenceType, referenceName, NULL AS entryName
    FROM reference_status
    WHERE cancelled = 0 AND (
      balanceWhole <> 0 OR balanceFrac <> 0 OR activeBalanceWhole <> 0 OR activeBalanceFrac <> 0
    )
    UNION ALL
    SELECT 'missing-reference', entry.referenceType, entry.referenceName, entry.name
    FROM reference_status AS refs
    JOIN AccountingLedgerEntry AS entry
      ON entry.referenceType IS refs.referenceType AND entry.referenceName IS refs.referenceName
    WHERE refs.cancelled IS NULL
    UNION ALL
    SELECT 'unreversed-cancellation', entry.referenceType, entry.referenceName, entry.name
    FROM reference_status AS refs
    JOIN AccountingLedgerEntry AS entry
      ON entry.referenceType = refs.referenceType AND entry.referenceName = refs.referenceName
    WHERE refs.cancelled <> 0 AND entry.reverts IS NULL
      AND (coalesce(entry.reverted, 0) = 0 OR NOT EXISTS (
        SELECT 1 FROM AccountingLedgerEntry AS reversal
        WHERE reversal.referenceType = entry.referenceType
          AND reversal.referenceName = entry.referenceName
          AND reversal.reverts = entry.name AND reversal.reverted <> 0
      ))
    ${unposted}
    ORDER BY referenceType, referenceName, kind, entryName`,
    [
      ...referenceTypes.flatMap((name) => [name, name]),
      ...postingTypes.flatMap((name) => [name, name, name]),
    ]
  );
}
