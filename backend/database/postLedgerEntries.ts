import { DEFAULT_USER } from 'fyo/utils/consts';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';
import { DEFAULT_MONEY_SCALE, sqlExactSum } from 'utils/exactMoney';
import { appendAuditLog } from './auditLog';
import type DatabaseCore from './core';
import type { FieldValueMap } from './types';

const ledger = ModelNameEnum.AccountingLedgerEntry;

export interface PostedLedgerEntries {
  inserted: string[];
  reverted: string[];
}

type StoredEntry = FieldValueMap & {
  name: string;
  debit: string;
  credit: string;
};

export async function postLedgerEntries(
  db: DatabaseCore,
  referenceType: string,
  referenceName: string,
  entries: FieldValueMap[],
  {
    reverse,
    user = DEFAULT_USER,
    scale = DEFAULT_MONEY_SCALE,
  }: {
    reverse: boolean;
    user?: string;
    scale?: number;
  }
): Promise<PostedLedgerEntries> {
  const reference = { referenceType, referenceName };
  if (!referenceType || !referenceName) {
    throw new ValidationError('Ledger posting requires a voucher reference');
  }

  return db.knex!.transaction(async (trx) => {
    const voucher = () => trx<StoredEntry>(ledger).where(reference);
    if (!reverse && (await voucher().first('name'))) {
      throw new ValidationError(
        `Ledger entries already exist for ${referenceType} ${referenceName}`
      );
    }

    const now = new Date().toISOString();
    const modified = { modified: now, modifiedBy: user };
    const activeOriginals = () =>
      voucher().whereNull('reverts').whereRaw('coalesce(reverted, 0) = 0');
    const originals = reverse ? await activeOriginals().select() : [];
    const lines = reverse
      ? originals.map((original) => ({
          ...original,
          created: now,
          createdBy: user,
          ...modified,
          date: now,
          debit: original.credit,
          credit: original.debit,
          reverts: original.name,
        }))
      : entries;

    // Ledger rows are written here, outside the ORM, so record them in the
    // audit trail in the same transaction.
    const audited = await trx.schema.hasTable('AuditLog');

    if (originals.length) {
      await activeOriginals().update({ reverted: true, ...modified });
      if (audited) {
        for (const original of originals) {
          await appendAuditLog(trx, ledger, original.name, 'update', original, {
            ...original,
            reverted: 1,
            ...modified,
          });
        }
      }
    }

    // Names are numeric strings, including in existing books. Allocate the
    // entire batch from the same database snapshot as the inserts.
    const { last } = (await trx(ledger)
      .select(trx.raw('coalesce(max(cast(name as integer)), 0) as last'))
      .first()) as { last: number };
    const inserted: string[] = [];
    for (const line of lines) {
      const name = String(last + inserted.length + 1).padStart(9, '0');
      const defaults: FieldValueMap = {
        created: now,
        createdBy: user,
        ...modified,
      };
      const row = {
        ...defaults,
        ...line,
        ...reference,
        name,
        reverts: reverse ? line.reverts : null,
        reverted: reverse,
      };
      await trx(ledger).insert(row);
      if (audited) {
        const stored = (await trx(ledger).where({ name }).first()) as
          | StoredEntry
          | undefined;
        await appendAuditLog(trx, ledger, name, 'insert', null, stored);
      }
      inserted.push(name);
    }

    const balance = sqlExactSum(
      [
        { column: 'debit', sign: 1 },
        { column: 'credit', sign: -1 },
      ],
      'balance',
      scale
    );
    const [unbalanced] = await voucher()
      .select(trx.raw(balance))
      .havingRaw('balanceWhole <> 0 OR balanceFrac <> 0');
    if (unbalanced) {
      throw new ValidationError(
        `Unbalanced ledger entries for ${referenceType} ${referenceName}`
      );
    }

    return { inserted, reverted: originals.map(({ name }) => name) };
  });
}
