import { DateTime } from 'luxon';
import { value } from './masters';
import type { TallyGroup } from './masters';
import type { XmlNode } from './xml';

export interface TallyPostingLine {
  ledgerName: string;
  amount: string;
}

export interface TallyBillAllocation {
  name: string;
  billType: string;
  amount: string;
}

export interface TallyLedgerEntry extends TallyPostingLine {
  isDeemedPositive: boolean;
  billAllocations: TallyBillAllocation[];
}

export interface TallyInventoryEntry {
  stockItemName: string;
  amount: string;
  rate: string;
  quantity: string;
  unit: string;
  rateUnit: string;
  actualQuantity: string;
  billedQuantity: string;
  discount: string;
  accountingAllocations: TallyPostingLine[];
}

export interface TallyVoucher {
  number: string;
  guid: string;
  date: string;
  type: string;
  baseType: string;
  /** Last known parent, for resolving an additional masters file at import. */
  typeRoot: string;
  reference: string;
  partyLedgerName: string;
  narration: string;
  isInvoice: boolean;
  isCancelled: boolean;
  isOptional: boolean;
  isDeleted: boolean;
  ledgerEntries: TallyLedgerEntry[];
  inventoryEntries: TallyInventoryEntry[];
}

const baseTypes = new Map(
  [
    'Sales',
    'Purchase',
    'Receipt',
    'Payment',
    'Credit Note',
    'Debit Note',
    'Journal',
    'Contra',
  ].map((type) => [type.toLowerCase(), type])
);

function typeRoot(name: string, parents: Map<string, string>): string {
  const visited = new Set<string>();
  while (name) {
    const key = name.toLowerCase();
    if (baseTypes.has(key)) {
      return baseTypes.get(key)!;
    }
    const parent = parents.get(key);
    if (!parent || /^primary$/i.test(parent)) {
      break;
    }
    if (visited.has(key)) {
      throw new Error(`Tally voucher type parent cycle at "${name}"`);
    }
    visited.add(key);
    name = parent;
  }
  return name;
}

export function resolveVoucherBaseType(
  voucher: TallyVoucher,
  voucherTypes: TallyGroup[] = []
): string {
  if (!voucherTypes.length) return voucher.baseType;
  const parents = new Map(
    voucherTypes.map(({ name, parent }) => [name.toLowerCase(), parent])
  );
  const root = typeRoot(voucher.typeRoot, parents);
  return root === voucher.typeRoot ? voucher.baseType : root;
}

function yes(node: XmlNode, name: string) {
  return /^yes$/i.test(value(node, name));
}

function ledgerAmount(node: XmlNode): TallyPostingLine {
  return {
    ledgerName: value(node, 'LEDGERNAME'),
    amount: value(node, 'AMOUNT'),
  };
}

function readLedgerEntry(node: XmlNode): TallyLedgerEntry {
  return {
    ...ledgerAmount(node),
    isDeemedPositive: yes(node, 'ISDEEMEDPOSITIVE'),
    billAllocations: node.children
      .filter((child) => child.name === 'BILLALLOCATIONS.LIST')
      .map((bill) => ({
        name: value(bill, 'NAME'),
        billType: value(bill, 'BILLTYPE'),
        amount: value(bill, 'AMOUNT'),
      })),
  };
}

function readInventoryEntry(node: XmlNode): TallyInventoryEntry {
  // Keep the decimal lexeme intact, including trailing zeros. An unsupported
  // compound quantity/rate leaves the candidate incomplete for journal fallback.
  const quantityPattern = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s+(.+))?$/;
  const actual = quantityPattern.exec(value(node, 'ACTUALQTY'));
  const billedText = value(node, 'BILLEDQTY');
  const billed = quantityPattern.exec(billedText);
  const quantity = billedText ? billed : actual;
  const rate = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*\/\s*(.+))?$/.exec(
    value(node, 'RATE')
  );
  return {
    stockItemName: value(node, 'STOCKITEMNAME'),
    amount: value(node, 'AMOUNT'),
    rate: rate?.[1] ?? '',
    rateUnit: rate?.[2] ?? '',
    quantity: quantity?.[1] ?? '',
    unit: quantity?.[2] ?? '',
    actualQuantity: actual?.[1] ?? '',
    billedQuantity: billed?.[1] ?? '',
    discount: value(node, 'DISCOUNT').replace(/\s*%$/, '') || '0',
    accountingAllocations: node.children
      .filter((child) => child.name === 'ACCOUNTINGALLOCATIONS.LIST')
      .map(ledgerAmount),
  };
}

export function parseTallyVouchers(
  root: XmlNode,
  voucherTypes: TallyGroup[] = []
): TallyVoucher[] {
  const parents = new Map(
    voucherTypes.map(({ name, parent }) => [name.toLowerCase(), parent])
  );
  const nodes: XmlNode[] = [];
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.name === 'TALLYMESSAGE') {
      for (const entry of node.children) {
        if (entry.name === 'VOUCHER') {
          nodes.push(entry);
        } else if (entry.name === 'VOUCHERTYPE') {
          parents.set(
            (entry.attrs.NAME ?? '').trim().toLowerCase(),
            value(entry, 'PARENT')
          );
        }
      }
    } else {
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i]);
    }
  }

  return nodes.map((node) => {
    const number = value(node, 'VOUCHERNUMBER');
    const isCancelled = yes(node, 'ISCANCELLED');
    const isOptional = yes(node, 'ISOPTIONAL');
    const isDeleted =
      yes(node, 'ISDELETED') || /^delete$/i.test(node.attrs.ACTION ?? '');
    const rawDate = value(node, 'DATE');
    const date = DateTime.fromFormat(rawDate, 'yyyyMMdd').toISODate();
    if (!date && !(isCancelled || isOptional || isDeleted)) {
      throw new Error(`Invalid Tally date "${rawDate}" on voucher "${number}"`);
    }
    const attributeType = node.attrs.VCHTYPE?.trim() ?? '';
    const type = value(node, 'VOUCHERTYPENAME') || attributeType;
    const resolved = typeRoot(type, parents);
    const fallback = typeRoot(attributeType || type, parents);
    return {
      number,
      guid: value(node, 'GUID'),
      date: date || '',
      type,
      baseType:
        baseTypes.get(resolved.toLowerCase()) ??
        (resolved !== type ? resolved : fallback),
      typeRoot: resolved,
      reference: value(node, 'REFERENCE'),
      partyLedgerName: value(node, 'PARTYLEDGERNAME'),
      narration: value(node, 'NARRATION'),
      isInvoice: yes(node, 'ISINVOICE'),
      isCancelled,
      isOptional,
      isDeleted,
      ledgerEntries: node.children
        .filter((child) =>
          ['ALLLEDGERENTRIES.LIST', 'LEDGERENTRIES.LIST'].includes(child.name)
        )
        .map(readLedgerEntry),
      inventoryEntries: node.children
        .filter((child) =>
          ['ALLINVENTORYENTRIES.LIST', 'INVENTORYENTRIES.LIST'].includes(
            child.name
          )
        )
        .map(readInventoryEntry),
    };
  });
}

/** Day Book layouts can expose the trade ledger only in the inventory
 * allocations. Where a top-level ledger is present it already owns that posting. */
export function postingLines(voucher: TallyVoucher): TallyPostingLine[] {
  const direct = new Set(
    voucher.ledgerEntries.map((entry) => entry.ledgerName)
  );
  return [
    ...voucher.ledgerEntries,
    ...voucher.inventoryEntries.flatMap((entry) =>
      entry.accountingAllocations.filter(
        (allocation) => !direct.has(allocation.ledgerName)
      )
    ),
  ];
}
