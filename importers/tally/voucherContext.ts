import { ValidationError } from 'fyo/utils/errors';
import type { Fyo } from 'fyo';
import type { DocValueMap } from 'fyo/core/types';
import type { TallyGroup } from './masters';
import type { TallyVoucher } from './vouchers';

export interface VoucherMapping {
  ledgerMapping: Record<string, string>;
  voucherTypes?: TallyGroup[];
}
export type VoucherMappingInput = VoucherMapping | Record<string, string>;

// Import metadata lives on the TallyImport single, so every write goes
// through the audited single path. Rows written by older builds already use
// parent "TallyImport" and these fieldnames, so they are read unchanged.
export const tallyImportSchema = 'TallyImport';
type ImportField = 'masterMapping' | 'voucherMap';

async function storedImportValue(fyo: Fyo, fieldname: ImportField) {
  const [row] = await fyo.db.getAllRaw('SingleValue', {
    fields: ['value'],
    filters: { parent: tallyImportSchema, fieldname },
  });
  return row?.value == null ? undefined : String(row.value);
}

async function storedMapping(fyo: Fyo): Promise<VoucherMapping | undefined> {
  const value = await storedImportValue(fyo, 'masterMapping');
  return value === undefined
    ? undefined
    : (JSON.parse(value) as VoucherMapping);
}

async function writeImportValue(
  fyo: Fyo,
  fieldname: ImportField,
  value: string | null
) {
  await fyo.db.update(tallyImportSchema, { [fieldname]: value });
}

/** Returns an undo step that restores one import metadata field. */
export async function rememberImportValue(fyo: Fyo, fieldname: ImportField) {
  const previous = await storedImportValue(fyo, fieldname);
  return () => writeImportValue(fyo, fieldname, previous ?? null);
}

// Keep import metadata in the same SQLite company as the documents. This also
// preserves names that literally end in "(Tally)" and zero-opening accounts.
export async function saveVoucherMapping(fyo: Fyo, mapping: VoucherMapping) {
  const previous = await storedMapping(fyo);
  const types = new Map(
    [...(previous?.voucherTypes ?? []), ...(mapping.voucherTypes ?? [])].map(
      (group) => [group.name, group]
    )
  );
  const value = JSON.stringify({
    ledgerMapping: { ...previous?.ledgerMapping, ...mapping.ledgerMapping },
    voucherTypes: [...types.values()],
  });
  if (JSON.stringify(previous) === value) return;
  await writeImportValue(fyo, 'masterMapping', value);
}

export async function getVoucherMapping(
  fyo: Fyo,
  provided?: VoucherMappingInput
) {
  const stored = await storedMapping(fyo);
  if (provided || stored) {
    const mapping = provided ?? stored!;
    if (typeof mapping.ledgerMapping === 'object') {
      const { ledgerMapping, voucherTypes } = mapping as VoucherMapping;
      return {
        ledgerMapping,
        voucherTypes: voucherTypes ?? stored?.voucherTypes ?? [],
      };
    }
    return {
      ledgerMapping: mapping as Record<string, string>,
      voucherTypes: stored?.voucherTypes ?? [],
    };
  }
  // Older masters imports have no metadata. Infer only unambiguous leaf
  // accounts. When two leaf names compete, callers can supply the original map.
  const leaves = await fyo.db.getAll('Account', {
    filters: { isGroup: false },
  });
  const names = leaves.map((row) => String(row.name));
  const candidates = new Map<string, Set<string>>();
  for (const name of names) {
    const base = name.replace(/ \(Tally(?: \d+)?\)$/, '');
    for (const key of [name, base]) {
      const options = candidates.get(key) ?? new Set<string>();
      options.add(name);
      candidates.set(key, options);
    }
  }
  const ledgerMapping = Object.fromEntries(
    [...candidates]
      .filter(([, options]) => options.size === 1)
      .map(([key, options]) => [key, [...options][0]])
  );
  return { ledgerMapping, voucherTypes: [] };
}

export function exactAmount(fyo: Fyo, text: string) {
  const precision = fyo.pesa(0).internal.precision;
  if (
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ||
    /[1-9]/.test(text.split('.')[1]?.slice(precision) ?? '')
  ) {
    throw new ValidationError(
      `Invalid or unrepresentable Tally amount "${text}"`
    );
  }
  return fyo.pesa(text.replace(/^\+/, ''));
}

export function skipReason(voucher: TallyVoucher) {
  if (voucher.isDeleted) return 'deleted';
  if (voucher.isCancelled) return 'cancelled';
  if (voucher.isOptional) return 'optional';
}

const legacyReferenceFields = {
  SalesInvoice: 'terms',
  PurchaseInvoice: 'terms',
  Payment: 'referenceId',
  JournalEntry: 'referenceNumber',
} as const;
export type VoucherDoctype = keyof typeof legacyReferenceFields;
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
  const counts = Object.create(null) as Record<
    string,
    Partial<Record<VoucherDoctype, number>>
  >;
  for (const { type, doctype } of rows) {
    const group = (counts[type] ??= {});
    group[doctype] = (group[doctype] ?? 0) + 1;
  }
  return counts;
}

type VoucherIdentity = Pick<VoucherResultRow, 'doctype' | 'name' | 'number'>;

export async function saveVoucherIndex(
  fyo: Fyo,
  index: Map<string, VoucherResultRow>
) {
  if (!index.size) return;
  const previous = await storedImportValue(fyo, 'voucherMap');
  const value = JSON.stringify(
    Object.fromEntries(
      [...index].map(([guid, { doctype, name, number }]) => [
        guid,
        { doctype, name, number },
      ])
    )
  );
  if (previous === value) return;
  await writeImportValue(fyo, 'voucherMap', value);
}

export async function loadVoucherIndex(fyo: Fyo) {
  const value = await storedImportValue(fyo, 'voucherMap');
  const stored = JSON.parse(value ?? '{}') as Record<string, VoucherIdentity>;
  const index = new Map<string, VoucherResultRow>(
    Object.entries(stored).map(([guid, row]) => [
      guid,
      { ...row, guid, type: '' },
    ])
  );
  function activeVoucher(
    guid: string,
    identity: VoucherIdentity,
    row?: DocValueMap
  ): VoucherResultRow {
    if (!row?.submitted || row.cancelled) {
      throw new Error(
        `Inactive Tally voucher GUID "${guid}" in ${identity.doctype} ${identity.name}`
      );
    }
    return {
      ...identity,
      guid,
      type: '',
      party: row.party as string | undefined,
      reason: /^Tally fallback: ([^\n]+)/.exec(String(row.userRemark))?.[1],
    };
  }
  for (const doctype of Object.keys(
    legacyReferenceFields
  ) as VoucherDoctype[]) {
    const field = legacyReferenceFields[doctype];
    const extra = doctype === 'JournalEntry' ? 'userRemark' : 'party';
    const fields = ['name', extra, 'submitted', 'cancelled'];
    const mapped = new Map(
      [...index.values()]
        .filter((row) => row.doctype === doctype)
        .map((row) => [row.name, row])
    );
    const names = [...mapped.keys()];
    for (let i = 0; i < names.length; i += 500) {
      const batch = names.slice(i, i + 500);
      const rows = await fyo.db.getAll(doctype, {
        fields,
        filters: { name: ['in', batch] },
      });
      const byName = new Map(rows.map((row) => [row.name, row]));
      for (const name of batch) {
        const { guid, number } = mapped.get(name)!;
        index.set(
          guid,
          activeVoucher(guid, { doctype, name, number }, byName.get(name))
        );
      }
    }

    const legacy = await fyo.db.getAll(doctype, {
      fields: [...fields, field],
      filters: { [field]: ['like', 'tally:%'] },
    });
    for (const row of legacy) {
      const name = String(row.name);
      if (mapped.has(name)) continue;
      const match = /^tally:(\S+) ([\s\S]*)$/.exec(String(row[field]));
      if (!match) continue;
      const guid = decodeURIComponent(match[1]);
      if (index.has(guid)) {
        throw new Error(
          `Duplicate Tally voucher GUID "${guid}" in ${doctype} ${name}`
        );
      }
      index.set(
        guid,
        activeVoucher(guid, { doctype, name, number: match[2] }, row)
      );
    }
  }
  return index;
}

const importQueue = new Map<string | Fyo, Promise<unknown>>();
export async function withImportQueue<T>(
  fyo: Fyo,
  work: () => Promise<T>
): Promise<T> {
  // Serialize imports sharing an open company so the existence checks and writes
  // stay ordered, including when a previous import needs to clean up.
  const path = fyo.db.dbPath;
  const key = path && path !== ':memory:' ? path : fyo;
  const previous = importQueue.get(key);
  const run = Promise.resolve(previous)
    .catch(() => undefined)
    .then(work);
  importQueue.set(key, run);
  try {
    return await run;
  } finally {
    if (importQueue.get(key) === run) {
      importQueue.delete(key);
    }
  }
}
