import type { Fyo } from 'fyo';
import type { Doc } from 'fyo/model/doc';
import { DateTime } from 'luxon';
import type { LedgerPosting } from 'models/Transactional/LedgerPosting';
import {
  exactAmount,
  getVoucherMapping,
  loadVoucherIndex,
  saveVoucherIndex,
  rememberImportValue,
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
  // Fyo submits across multiple database calls, so a failed batch is undone
  // here in reverse order. Posted documents are immutable (audit trail): a
  // voucher that reached submission is cancelled, which reverses its ledger
  // rows and the outstanding it moved on parties and bills; a draft that never
  // posted is deleted. Cancelled vouchers keep their numbers, so number series
  // are not wound back. runTallyImport also wraps the whole run in one SQLite
  // transaction, so in the app a failed or previewed import leaves no trace.
  const undo: (() => Promise<void>)[] = [];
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
  function track(doc: Doc) {
    const schema = doc.schemaName as VoucherDoctype;
    undo.push(async () => {
      if (!doc.name || !(doc.created instanceof Date)) return;
      const [row] = await fyo.db.getAll(schema, {
        fields: ['created', 'submitted', 'cancelled'],
        filters: { name: doc.name },
      });
      // The parent can be inserted even if inserting its children fails.
      if (!(row?.created instanceof Date) || +row.created !== +doc.created)
        return;
      fyo.doc.removeFromCache(schema, doc.name);
      if (row.submitted) {
        if (!row.cancelled)
          await (await fyo.doc.getDoc(schema, doc.name)).cancel();
        return;
      }
      await fyo.db.delete(schema, doc.name);
    });
  }
  async function submit(doc: Doc) {
    track(doc);
    await doc.sync();
    await doc.submit();
  }
  async function discardDraft(doc: Doc) {
    const schema = doc.schemaName as VoucherDoctype;
    undo.pop();
    if (doc.name && (await fyo.db.exists(schema, doc.name)))
      await fyo.db.delete(schema, doc.name);
    fyo.doc.removeFromCache(schema, doc.name!);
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
        // Compare the native document's posting with Tally's before it is
        // posted: a posted voucher can only be cancelled, never withdrawn.
        track(doc);
        await doc.sync();
        await doc.runFormulas();
        reason = await plannedDifference(fyo, doc, rows);
        if (reason) {
          await discardDraft(doc);
          doc = undefined;
        } else {
          await doc.submit();
          // Submission runs formulas again; the stored GL must still match.
          const difference = await storedDifference(fyo, doc, rows);
          if (difference) throw new Error(`Voucher "${number}": ${difference}`);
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
      undo.push(await rememberImportValue(fyo, 'voucherMap'));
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

async function plannedDifference(fyo: Fyo, doc: Doc, rows: PostingRow[]) {
  const posting = await (
    doc as Doc & { getPosting?: () => Promise<LedgerPosting | null> }
  ).getPosting?.();
  const entries: PostingRow[] = (posting?.entries ?? []).map((entry) => ({
    account: entry.account!,
    debit: entry.debit!,
    credit: entry.credit!,
  }));
  return postingDifference(fyo, rows, entries);
}

async function storedDifference(fyo: Fyo, doc: Doc, rows: PostingRow[]) {
  const entries = (await fyo.db.getAll('AccountingLedgerEntry', {
    fields: ['account', 'debit', 'credit'],
    filters: { referenceType: doc.schemaName, referenceName: doc.name! },
  })) as PostingRow[];
  return postingDifference(fyo, rows, entries);
}
