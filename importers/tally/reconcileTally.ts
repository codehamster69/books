import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import { unitsFromParts, unitsToDecimal } from 'utils/exactMoney';
import { TALLY_OPENING_REFERENCE } from './importMasters';
import type { TallyMasters } from './masters';
import {
  exactAmount,
  getVoucherMapping,
  loadVoucherIndex,
  skipReason,
  summarize,
} from './voucherContext';
import type { VoucherMappingInput, VoucherResultRow } from './voucherContext';
import { postingLines } from './vouchers';
import type { TallyVoucher } from './vouchers';

export async function reconcileTally(
  fyo: Fyo,
  masters: TallyMasters,
  vouchers: TallyVoucher[],
  options: { toDate: string | Date; mapping?: VoucherMappingInput }
) {
  const date =
    options.toDate instanceof Date
      ? DateTime.fromJSDate(options.toDate)
      : DateTime.fromISO(options.toDate);
  if (!date.isValid) throw new Error('Invalid Tally reconciliation date');
  const cutoff = date.toISODate();
  const { ledgerMapping } = await getVoucherMapping(fyo, options.mapping);
  const index = await loadVoucherIndex(fyo);
  const [opening] = await fyo.db.getAllRaw('JournalEntry', {
    fields: ['date'],
    filters: {
      entryType: 'Opening Entry',
      referenceNumber: TALLY_OPENING_REFERENCE,
    },
  });
  const openingDate = opening
    ? String(opening.date).slice(0, 10)
    : masters.booksFrom;
  const openingInRange = !openingDate || openingDate <= cutoff;
  const zero = fyo.pesa(0);
  const expected = new Map(
    masters.ledgers.map(({ name, openingBalance }) => [
      name,
      openingInRange ? exactAmount(fyo, openingBalance) : zero,
    ])
  );

  const seen = new Set<string>();
  const imported: VoucherResultRow[] = [];
  const skipped: {
    guid: string;
    number: string;
    type: string;
    reason: string;
  }[] = [];
  const missing: { guid: string; number: string; type: string }[] = [];
  for (const voucher of vouchers) {
    const { guid, number, type } = voucher;
    if (voucher.date > cutoff || (guid && seen.has(guid))) continue;
    const reason = skipReason(voucher);
    if (reason) {
      skipped.push({ guid, number, type, reason });
      continue;
    }
    seen.add(guid);
    const document = index.get(guid);
    if (document) imported.push({ ...document, type });
    else missing.push({ guid, number, type });

    // Include eligible source lines even when a submitted document is missing:
    // omitting both sides of a lost voucher could otherwise show a false match.
    for (const { ledgerName, amount } of postingLines(voucher)) {
      const balance = expected.get(ledgerName);
      if (!balance)
        throw new Error(
          `Unknown Tally ledger "${ledgerName}" on voucher "${number}"`
        );
      expected.set(ledgerName, balance.add(exactAmount(fyo, amount)));
    }
  }

  const scale = zero.internal.precision;
  const totals = await fyo.db.getLedgerTotals(
    [{ fromDate: '0001-01-01', toDate: date.plus({ days: 1 }).toISODate() }],
    scale
  );
  const balanceByAccount = new Map<string, bigint>();
  let debit = 0n;
  let credit = 0n;
  for (const entry of totals) {
    const cr = unitsFromParts(entry.creditWhole, entry.creditFrac, scale);
    const dr = unitsFromParts(entry.debitWhole, entry.debitFrac, scale);
    debit += dr;
    credit += cr;
    balanceByAccount.set(entry.account, cr - dr);
  }

  let tallyTotal = zero;
  let ledraTotal = zero;
  const rows = masters.ledgers.map(({ name: tallyName, closingBalance }) => {
    const account = Object.hasOwn(ledgerMapping, tallyName)
      ? ledgerMapping[tallyName]
      : undefined;
    if (!account)
      throw new Error(`Missing Tally ledger mapping for "${tallyName}"`);
    const tally = expected.get(tallyName)!;
    const ledra = fyo.pesa(
      unitsToDecimal(balanceByAccount.get(account) ?? 0n, scale)
    );
    // Tally supplies no date on CLOSINGBALANCE. For this comparison the
    // caller supplies the end date of that masters export as toDate.
    const closing =
      closingBalance === undefined
        ? undefined
        : exactAmount(fyo, closingBalance);
    tallyTotal = tallyTotal.add(tally);
    ledraTotal = ledraTotal.add(ledra);
    return {
      tallyName,
      account,
      tally: tally.store,
      ledra: ledra.store,
      // Tally and Ledra are both signed credit minus debit.
      difference: ledra.sub(tally).store,
      closingBalance: closing?.store,
      closingDifference: closing && ledra.sub(closing).store,
      ok: tally.eq(ledra) && (!closing || closing.eq(ledra)),
    };
  });

  return {
    ok: rows.every((row) => row.ok) && !missing.length && debit === credit,
    rows,
    totals: {
      debit: unitsToDecimal(debit, scale),
      credit: unitsToDecimal(credit, scale),
      tally: tallyTotal.store,
      ledra: ledraTotal.store,
      difference: ledraTotal.sub(tallyTotal).store,
    },
    counts: summarize(imported),
    fallbacks: imported.filter((row) => row.reason),
    skipped,
    missing,
  };
}
