import type { Fyo } from 'fyo';
import type { TallyGroup } from './masters';
import type { TallyVoucher } from './vouchers';

export interface VoucherMapping {
  ledgerMapping: Record<string, string>;
  voucherTypes?: TallyGroup[];
}
export type VoucherMappingInput = VoucherMapping | Record<string, string>;

const mappingKey = 'tally:master-mapping';

async function storedMapping(fyo: Fyo): Promise<VoucherMapping | undefined> {
  const [row] = await fyo.db.getAllRaw('SingleValue', {
    fields: ['value'],
    filters: { name: mappingKey },
  });
  return row && JSON.parse(String(row.value)) as VoucherMapping;
}

// Keep import metadata in the same SQLite company as the documents. This also
// preserves names that literally end in "(Tally)" and zero-opening accounts.
export async function saveVoucherMapping(fyo: Fyo, mapping: VoucherMapping) {
  const previous = await storedMapping(fyo);
  const types = new Map(
    [...(previous?.voucherTypes ?? []), ...(mapping.voucherTypes ?? [])]
      .map(group => [group.name, group])
  );
  const value = JSON.stringify({
    ledgerMapping: { ...previous?.ledgerMapping, ...mapping.ledgerMapping },
    voucherTypes: [...types.values()],
  });
  if (JSON.stringify(previous) === value) return;
  if (previous) {
    await fyo.db.update('SingleValue', {name: mappingKey, value});
  } else {
    await fyo.doc.getNewDoc('SingleValue', {
      name: mappingKey, parent: 'TallyImport', fieldname: 'masterMapping', value,
    }, false).sync();
  }
}

export async function getVoucherMapping(fyo: Fyo, provided?: VoucherMappingInput) {
  const stored = await storedMapping(fyo);
  if (provided || stored) {
    const mapping = provided ?? stored!;
    if (typeof mapping.ledgerMapping === 'object') {
      const { ledgerMapping, voucherTypes } = mapping as VoucherMapping;
      return { ledgerMapping, voucherTypes: voucherTypes ?? stored?.voucherTypes ?? [] };
    }
    return { ledgerMapping: mapping as Record<string,string>, voucherTypes: stored?.voucherTypes ?? [] };
  }
  // Older masters imports have no metadata. Infer only unambiguous leaf
  // accounts. When two leaf names compete, callers can supply the original map.
  const leaves = await fyo.db.getAll('Account', {filters: {isGroup: false}});
  const names = leaves.map(row => String(row.name));
  const candidates = new Map<string, Set<string>>();
  for (const name of names) {
    const base = name.replace(/ \(Tally(?: \d+)?\)$/, '');
    for (const key of [name, base]) {
      const options = candidates.get(key) ?? new Set<string>();
      options.add(name);
      candidates.set(key, options);
    }
  }
  const ledgerMapping = Object.fromEntries([...candidates].filter(([, options]) => options.size === 1).map(([key, options]) => [key,[...options][0]]));
  return {ledgerMapping, voucherTypes: []};
}

export function exactAmount(fyo: Fyo, text: string) {
  const precision = fyo.pesa(0).internal.precision;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ||
      /[1-9]/.test(text.split('.')[1]?.slice(precision) ?? '')) {
    throw new Error(`Invalid or unrepresentable Tally amount "${text}"`);
  }
  return fyo.pesa(text.replace(/^\+/, ''));
}

export function skipReason(voucher: TallyVoucher) {
  if (voucher.isDeleted) return 'deleted';
  if (voucher.isCancelled) return 'cancelled';
  if (voucher.isOptional) return 'optional';
}

export const referenceFields = {
  SalesInvoice: 'terms',
  PurchaseInvoice: 'terms',
  Payment: 'referenceId',
  JournalEntry: 'referenceNumber',
} as const;
export type VoucherDoctype = keyof typeof referenceFields;
export interface VoucherResultRow {
  guid: string;
  number: string;
  type: string;
  doctype: VoucherDoctype;
  name: string;
  party?: string;
  reason?: string;
}

export function summarize(rows: VoucherResultRow[]) {
  const counts: Record<string, Partial<Record<VoucherDoctype, number>>> = Object.create(null);
  for (const {type, doctype} of rows) {
    const group = counts[type] ??= {};
    group[doctype] = (group[doctype] ?? 0) + 1;
  }
  return counts;
}

export async function loadVoucherIndex(fyo: Fyo) {
  const index = new Map<string, VoucherResultRow>();
  for (const doctype of Object.keys(referenceFields) as VoucherDoctype[]) {
    const field = referenceFields[doctype];
    const extra = doctype === 'JournalEntry' ? 'userRemark' : 'party';
    const rows = await fyo.db.getAll(doctype, {
      fields: ['name',field,extra,'submitted','cancelled'],
      filters: {[field]: ['like','tally:%']},
    });
    for (const row of rows) {
      const match = /^tally:(\S+) ([\s\S]*)$/.exec(String(row[field]));
      if (!match) continue;
      const guid = decodeURIComponent(match[1]);
      if (index.has(guid) || !row.submitted || row.cancelled) {
        throw new Error(`Duplicate or inactive Tally voucher GUID "${guid}" in ${doctype} ${row.name}`);
      }
      index.set(guid, {
        guid, number: match[2], type: '', doctype, name: String(row.name),
        party: row.party as string | undefined,
        reason: /^Tally fallback: ([^\n]+)/.exec(String(row.userRemark))?.[1],
      });
    }
  }
  return index;
}
