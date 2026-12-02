import type { Fyo } from 'fyo';
import type { Doc } from 'fyo/model/doc';
import { DateTime } from 'luxon';
import {
  exactAmount,
  getVoucherMapping,
  loadVoucherIndex,
  saveVoucherIndex,
  voucherMapKey,
  withImportQueue,
  skipReason,
  summarize,
} from './voucherContext';
import type {
  VoucherDoctype,
  VoucherMappingInput,
  VoucherResultRow,
} from './voucherContext';
import { buildVoucherCandidate, postingDifference } from './voucherPosting';
import type { PostingRow } from './voucherPosting';
import { postingLines, resolveVoucherBaseType } from './vouchers';
import type { TallyVoucher } from './vouchers';

export { reconcileTally } from './reconcileTally';

export interface TallyVoucherImportResult {
  documents: VoucherResultRow[];
  created: number;
  skippedExisting: number;
  skipped: { guid: string; number: string; type: string; reason: string }[];
  warnings: string[];
  counts: ReturnType<typeof summarize>;
}

function priority(type: string) {
  if (type === 'Sales' || type === 'Purchase') return 0;
  if (type === 'Receipt' || type === 'Payment') return 2;
  return 1;
}

export async function importTallyVouchers(
  fyo: Fyo,
  vouchers: TallyVoucher[],
  options: { mapping?: VoucherMappingInput } = {}
): Promise<TallyVoucherImportResult> {
  return withImportQueue(fyo, () => runImport(fyo, vouchers, options.mapping));
}

async function runImport(
  fyo: Fyo,
  vouchers: TallyVoucher[],
  mapping?: VoucherMappingInput
): Promise<TallyVoucherImportResult> {
  const { ledgerMapping, voucherTypes } = await getVoucherMapping(fyo, mapping);
  const index = await loadVoucherIndex(fyo);
  const billIndex = new Map<string, string | undefined>();
  const billKey = (schema: string, party: string | undefined, bill: string) =>
    JSON.stringify([schema, party, bill]);
  function indexBill(row: VoucherResultRow) {
    if (row.doctype !== 'SalesInvoice' && row.doctype !== 'PurchaseInvoice')
      return;
    const key = billKey(row.doctype, row.party, row.number);
    billIndex.set(key, billIndex.has(key) ? undefined : row.name);
  }
  for (const row of index.values()) indexBill(row);
  const documents: VoucherResultRow[] = [];
  const skipped: TallyVoucherImportResult['skipped'] = [];
  const warnings: string[] = [];
  let skippedExisting = 0;
  // Fyo submits across multiple database calls. Keep undo actions in dependency
  // order so a failed candidate or batch also restores bills and number series.
  const undo: (() => Promise<void>)[] = [];
  async function remember(schema: string, name: string, fields: string[]) {
    const values = await fyo.db.get(schema, name, ['name', ...fields]);
    undo.push(async () => {
      if (values.name) await fyo.db.update(schema, values);
      else if (await fyo.db.exists(schema, name))
        await fyo.db.delete(schema, name);
      fyo.doc.removeFromCache(schema, name);
    });
  }
  async function rollback(start: number) {
    const errors: unknown[] = [];
    for (const restore of undo.splice(start).reverse()) {
      try {
        await restore();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, 'Tally voucher rollback failed');
  }

  async function submit(doc: Doc) {
    if (doc.party)
      await remember('Party', String(doc.party), [
        'outstandingAmount',
        'modified',
        'modifiedBy',
      ]);
    const billFields = [
      'outstandingAmount',
      'isReturned',
      'isFullyReturned',
      'modified',
      'modifiedBy',
    ];
    if (doc.returnAgainst)
      await remember(doc.schemaName, String(doc.returnAgainst), billFields);
    for (const ref of (doc.for as Doc[] | undefined) ?? []) {
      await remember(
        String(ref.referenceType),
        String(ref.referenceName),
        billFields
      );
    }
    if (doc.numberSeries)
      await remember('NumberSeries', String(doc.numberSeries), [
        'current',
        'modified',
        'modifiedBy',
      ]);
    const schema = doc.schemaName as VoucherDoctype;
    undo.push(async () => {
      if (!doc.name || !(doc.created instanceof Date)) return;
      const saved = await fyo.db.get(schema, doc.name, ['created']);
      // The parent can be inserted even if inserting its children fails.
      if (!(saved.created instanceof Date) || +saved.created !== +doc.created)
        return;
      await fyo.db.deleteAll('AccountingLedgerEntry', {
        referenceType: schema,
        referenceName: doc.name,
      });
      if (doc.shouldDocSyncToERPNext) {
        await fyo.db.deleteAll('ERPNextSyncQueue', {
          referenceType: schema,
          documentName: doc.name,
        });
      }
      await fyo.db.delete(schema, doc.name);
      fyo.doc.removeFromCache(schema, doc.name);
    });
    await doc.sync();
    await doc.submit();
  }
  const ordered = vouchers
    .map((v) => ({ ...v, baseType: resolveVoucherBaseType(v, voucherTypes) }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        priority(a.baseType) - priority(b.baseType)
    );
  try {
    for (const voucher of ordered) {
      const { guid, number, type, baseType } = voucher;
      const skippedReason = skipReason(voucher);
      if (skippedReason) {
        skipped.push({ guid, number, type, reason: skippedReason });
        continue;
      }
      if (!guid) throw new Error(`Missing GUID on Tally voucher "${number}"`);
      if (index.has(guid)) {
        skippedExisting++;
        continue;
      }
      if (
        voucher.partyLedgerName &&
        !Object.hasOwn(ledgerMapping, voucher.partyLedgerName)
      ) {
        throw new Error(
          `Unknown Tally party ledger "${voucher.partyLedgerName}" on voucher "${number}"`
        );
      }
      const zero = fyo.pesa(0);
      let balance = zero;
      const rows = postingLines(voucher).map(({ ledgerName, amount }) => {
        if (!Object.hasOwn(ledgerMapping, ledgerName))
          throw new Error(
            `Unknown Tally ledger "${ledgerName}" on voucher "${number}"`
          );
        const value = exactAmount(fyo, amount);
        balance = balance.add(value);
        return {
          account: ledgerMapping[ledgerName],
          debit: value.lt(0) ? value.abs() : zero,
          credit: value.gt(0) ? value : zero,
        };
      });
      if (!rows.length || !balance.isZero())
        throw new Error(
          `Empty or unbalanced Tally voucher "${number}" (${balance.round(2)})`
        );
      const candidate = await buildVoucherCandidate(
        fyo,
        voucher,
        ledgerMapping,
        (schema, party, bill) => billIndex.get(billKey(schema, party, bill)),
        rows
      );
      let { doc, reason }: { doc?: Doc; reason?: string } = candidate;
      if (doc) {
        const checkpoint = undo.length;
        await submit(doc);
        // Submission runs formulas again and may change a posting. Verify the
        // stored GL before keeping any of its effects on bills and parties.
        reason = await storedDifference(fyo, doc, rows);
        if (reason) {
          await rollback(checkpoint);
          doc = undefined;
        }
      }
      if (!doc) {
        let entryType = 'Journal Entry';
        if (baseType === 'Contra') {
          const hasBank = (
            await Promise.all(
              rows.map((r) => fyo.getValue('Account', r.account, 'accountType'))
            )
          ).includes('Bank');
          entryType = hasBank ? 'Bank Entry' : 'Cash Entry';
        }
        doc = fyo.doc.getNewDoc(
          'JournalEntry',
          {
            date: DateTime.fromISO(voucher.date).toJSDate(),
            entryType,
            accounts: rows,
            referenceNumber: number,
            userRemark: [
              reason && `Tally fallback: ${reason}`,
              voucher.narration,
            ]
              .filter(Boolean)
              .join('\n'),
          },
          false
        );
        await submit(doc);
        const difference = await storedDifference(fyo, doc, rows);
        if (difference)
          throw new Error(`Journal for "${number}": ${difference}`);
        if (reason) warnings.push(`${number}: ${reason}`);
      }
      const result = {
        guid,
        number,
        type,
        doctype: doc.schemaName as VoucherDoctype,
        name: doc.name!,
        party: doc.party as string | undefined,
        reason,
      };
      index.set(guid, result);
      indexBill(result);
      documents.push(result);
    }
    if (index.size) {
      await remember('SingleValue', voucherMapKey, ['value']);
      await saveVoucherIndex(fyo, index);
    }
  } catch (error) {
    try {
      await rollback(0);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'Tally voucher rollback failed'
      );
    }
    throw error;
  }
  return {
    documents,
    created: documents.length,
    skippedExisting,
    skipped,
    warnings,
    counts: summarize(documents),
  };
}

async function storedDifference(fyo: Fyo, doc: Doc, rows: PostingRow[]) {
  const entries = (await fyo.db.getAll('AccountingLedgerEntry', {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceType: doc.schemaName, referenceName: doc.name! },
  })) as PostingRow[];
  return postingDifference(fyo, rows, entries);
}
