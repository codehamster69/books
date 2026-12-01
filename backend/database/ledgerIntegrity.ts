import { DEFAULT_MONEY_SCALE, sqlExactSum } from 'utils/exactMoney';
import type DatabaseCore from './core';

export interface LedgerIntegrityIssue {
  kind: 'unbalanced' | 'missing-reference' | 'unreversed-cancellation';
  referenceType: string | null;
  referenceName: string | null;
  entryName: string | null;
}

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
    ORDER BY referenceType, referenceName, kind, entryName`,
    referenceTypes.flatMap((name) => [name, name])
  );
}
