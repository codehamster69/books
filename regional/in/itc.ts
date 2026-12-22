/** Input tax credit given back, taken back, and paid to customs. */
import type { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import type { PurchaseInvoice } from 'models/regionalModels/in/PurchaseInvoice';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import { DEFAULT_MONEY_SCALE } from 'utils/exactMoney';

export type ReversalReason =
  | 'Rule 37'
  | 'Rule 37A'
  | 'Rule 38'
  | 'Rule 42'
  | 'Rule 43'
  | 'Section 17(5)'
  | 'Other';

/**
 * Credit lost for good goes in GSTR-3B Table 4(B)(1); credit that can come
 * back later in 4(B)(2) (CBIC Circular 170/02/2022, para 4.3).
 */
export function isPermanentReversal(reason: ReversalReason): boolean {
  return ['Rule 38', 'Rule 42', 'Rule 43', 'Section 17(5)'].includes(reason);
}

export interface ItcHeads {
  igst: Money;
  cgst: Money;
  sgst: Money;
}

export interface ItcReversalRow extends ItcHeads {
  type: 'Reverse' | 'Reclaim';
  reason: ReversalReason;
  purchaseInvoice?: string;
}

/** Posted reversal entries between two days, both included. */
export async function getItcReversals(
  fyo: Fyo,
  fromDate: string,
  toDate: string,
  filters: Record<string, string> = {}
): Promise<ItcReversalRow[]> {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.ItcReversal, {
    fields: ['type', 'reason', 'purchaseInvoice', 'igst', 'cgst', 'sgst'],
    filters: {
      ...filters,
      submitted: true,
      cancelled: false,
      date: dayFilter(fromDate, toDate),
    },
  });
  const money = (value: unknown) => fyo.pesa((value as string) || 0);
  return rows.map((row) => ({
    type: row.type as ItcReversalRow['type'],
    reason: row.reason as ReversalReason,
    purchaseInvoice: (row.purchaseInvoice as string) || undefined,
    igst: money(row.igst),
    cgst: money(row.cgst),
    sgst: money(row.sgst),
  }));
}

const dayFilter = (fromDate: string, toDate: string) => [
  '>=',
  fromDate,
  '<',
  DateTime.fromISO(toDate).plus({ days: 1 }).toISODate(),
];

export interface ImportIgst {
  igst: Money;
  capitalGoods: boolean;
  blocked: boolean;
}

/** IGST paid on bills of entry between two days, both included. */
export async function getImportIgst(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<ImportIgst[]> {
  const entries = await fyo.db.getAllRaw(ModelNameEnum.BillOfEntry, {
    fields: ['name'],
    filters: {
      submitted: true,
      cancelled: false,
      date: dayFilter(fromDate, toDate),
    },
  });
  if (!entries.length) {
    return [];
  }
  const items = await fyo.db.getAllRaw(ModelNameEnum.BillOfEntryItem, {
    fields: ['igst', 'capitalGoods', 'blockedCredit'],
    filters: { parent: ['in', entries.map(({ name }) => String(name))] },
  });
  return items.map((item) => ({
    igst: fyo.pesa((item.igst as string) || 0),
    capitalGoods: !!item.capitalGoods,
    blocked: !!item.blockedCredit,
  }));
}

/** Days a supplier may stay unpaid before the credit goes back (rule 37). */
export const PAYMENT_DAYS = 180;

export interface UnpaidCredit extends ItcHeads {
  name: string;
  billNo: string;
  party: string;
  date: string;
  /** The last day to pay before the credit has to go back */
  payBy: string;
  unpaid: Money;
  type: ItcReversalRow['type'];
}

/**
 * Credit to give back on bills unpaid for more than 180 days from the
 * supplier's invoice date, in proportion to what is unpaid, and credit to
 * take back on bills paid since (CGST Rules, rule 37). Reverse charge bills
 * are outside the rule (CGST Act, s.16(2), second proviso).
 */
export async function getUnpaidCredits(
  fyo: Fyo,
  asOfDate: string,
  onlyBill?: string
): Promise<UnpaidCredit[]> {
  const zero = fyo.pesa(0);
  const store = zero.store;
  const dot = store.indexOf('.');
  const balances = await fyo.db.getOutstanding({
    invoiceType: ModelNameEnum.PurchaseInvoice,
    asOfDate,
    moneyScale: dot === -1 ? DEFAULT_MONEY_SCALE : store.length - dot - 1,
    byBill: true,
  });
  // With `byBill`, `party` holds the bill's name.
  const unpaid = new Map(
    balances.map(({ party, total }) => [party, fyo.pesa(total)])
  );
  const reversed = new Map<string, ItcHeads>();
  for (const row of await getItcReversals(fyo, '1900-01-01', asOfDate, {
    reason: 'Rule 37',
  })) {
    const total = reversed.get(row.purchaseInvoice ?? '') ?? {
      igst: zero,
      cgst: zero,
      sgst: zero,
    };
    const sign = row.type === 'Reclaim' ? -1 : 1;
    reversed.set(row.purchaseInvoice ?? '', {
      igst: total.igst.add(row.igst.mul(sign)),
      cgst: total.cgst.add(row.cgst.mul(sign)),
      sgst: total.sgst.add(row.sgst.mul(sign)),
    });
  }

  const suppliers = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.Party, {
        fields: ['name', 'gstin'],
      })
    )
      .filter(({ gstin }) => gstin)
      .map(({ name }) => String(name))
  );
  const bills = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields: [
      'name',
      'party',
      'date',
      'billNo',
      'billDate',
      'returnAgainst',
      'reverseCharge',
    ],
    filters: {
      submitted: true,
      cancelled: false,
      ...(onlyBill ? { name: onlyBill } : {}),
    },
  });

  const result: UnpaidCredit[] = [];
  for (const bill of bills) {
    const name = String(bill.name);
    const balance = unpaid.get(name) ?? zero;
    const given = reversed.get(name);
    if (
      bill.returnAgainst ||
      bill.reverseCharge ||
      !suppliers.has(String(bill.party)) ||
      (!balance.isPositive() && !given)
    ) {
      continue;
    }
    const billed = DateTime.fromJSDate(
      new Date(String(bill.billDate || bill.date))
    ).startOf('day');
    const payBy = billed.plus({ days: PAYMENT_DAYS }).toISODate();
    const isLate = asOfDate > payBy;
    if (!isLate && !given) {
      continue;
    }

    const doc = (await fyo.doc.getDoc(
      ModelNameEnum.PurchaseInvoice,
      name
    )) as PurchaseInvoice;
    const total = doc.baseGrandTotal ?? zero;
    const share =
      isLate && balance.isPositive() && total.isPositive()
        ? Math.min(balance.float / total.float, 1)
        : 0;
    const credit = await doc.getClaimedCredit();
    const due = (head: keyof ItcHeads) =>
      credit[head]
        .mul(share)
        .clip(2)
        .sub(given?.[head] ?? zero);
    const heads = { igst: due('igst'), cgst: due('cgst'), sgst: due('sgst') };
    const sum = heads.igst.add(heads.cgst).add(heads.sgst);
    if (sum.abs().lt(0.01)) {
      continue;
    }
    result.push({
      name,
      billNo: String(bill.billNo ?? ''),
      party: String(bill.party),
      date: billed.toISODate(),
      payBy,
      unpaid: balance,
      type: sum.isNegative() ? 'Reclaim' : 'Reverse',
      igst: heads.igst.abs(),
      cgst: heads.cgst.abs(),
      sgst: heads.sgst.abs(),
    });
  }
  return result.sort(
    (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)
  );
}
