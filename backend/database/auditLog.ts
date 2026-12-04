import { createHash } from 'crypto';
import type { Knex } from 'knex';
import { userInfo } from 'os';
import auditSchema from 'schemas/core/AuditLog.json';
import {
  addDecimals,
  decimalFromText,
  decimalToText,
  DEFAULT_MONEY_SCALE,
} from 'utils/exactMoney';
import type { ExactDecimal } from 'utils/exactMoney';
import { currentClient } from './requestContext';

export type AuditAction =
  | 'insert'
  | 'update'
  | 'delete'
  | 'rename'
  | 'submit'
  | 'cancel';

type AuditLogPayload = {
  name: string;
  seq: number;
  timestamp: string;
  user: string;
  schemaName: string;
  docName: string;
  action: AuditAction;
  before: string | null;
  after: string | null;
  prevHash: string;
};

type AuditLogRow = AuditLogPayload & { hash: string };
type Verification = { ok: boolean; brokenSeq: number | null };
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const tableName = 'AuditLog';
const genesisHash = '0'.repeat(64);
const anchorName = 'audit started';
const batchSize = 1000;
const osUser = getAuditUser();
const auditUsers = new Map<string, string>();

/**
 * The signed-in Ledra user of the current client (this window, or a computer
 * on the LAN), or the OS user when the company has no users.
 */
export function setAuditUser(username?: string): void {
  if (username) {
    auditUsers.set(currentClient(), username);
  } else {
    auditUsers.delete(currentClient());
  }
}

/** Forget every client's user, as when the company is closed. */
export function clearAuditUsers(): void {
  auditUsers.clear();
}

function getCurrentAuditUser(): string {
  return auditUsers.get(currentClient()) ?? osUser;
}
const actions = new Set<AuditAction>([
  'insert',
  'update',
  'delete',
  'rename',
  'submit',
  'cancel',
]);

function canonicalJson(value: Json): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }

  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${entries.join(',')}}`;
}

function serializeSnapshot(snapshot: unknown): string | null {
  const json = JSON.stringify(snapshot);
  return json === undefined || json === 'null'
    ? null
    : canonicalJson(JSON.parse(json) as Json);
}

function hashPayload(payload: AuditLogPayload): string {
  return createHash('sha256')
    .update(payload.prevHash)
    .update(canonicalJson(payload))
    .digest('hex');
}

function hashTrialBalance(trialBalance: Json[]): string {
  return createHash('sha256').update(canonicalJson(trialBalance)).digest('hex');
}

function getAuditUser(): string {
  try {
    return userInfo().username || 'local';
  } catch {
    return 'local';
  }
}

async function writeAuditRow(
  trx: Knex.Transaction,
  seq: number,
  prevHash: string,
  schemaName: string,
  docName: string,
  action: AuditAction,
  before: unknown,
  after: unknown
): Promise<void> {
  const payload: AuditLogPayload = {
    name: String(seq),
    seq,
    timestamp: new Date().toISOString(),
    user: getCurrentAuditUser(),
    schemaName,
    docName,
    action,
    before: serializeSnapshot(before),
    after: serializeSnapshot(after),
    prevHash,
  };
  await trx<AuditLogRow>(tableName).insert({
    ...payload,
    hash: hashPayload(payload),
  });
}

async function getAuditHead(knex: Knex) {
  const head = await knex<AuditLogRow>(tableName)
    .orderBy('seq', 'desc')
    .first<
      Pick<AuditLogRow, 'seq' | 'hash'> & { highWaterMark: number | null }
    >(
      'seq',
      'hash',
      knex.raw('(select seq from sqlite_sequence where name = ?) as ??', [
        tableName,
        'highWaterMark',
      ])
    );

  if (
    !head ||
    head.highWaterMark === null ||
    head.highWaterMark < head.seq ||
    !Number.isSafeInteger(head.highWaterMark + 1) ||
    !Number.isSafeInteger(head.seq) ||
    head.seq < 1 ||
    typeof head.hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(head.hash)
  ) {
    return null;
  }

  return { nextSeq: head.highWaterMark + 1, hash: head.hash };
}

async function hasAuditLogColumns(knex: Knex): Promise<boolean> {
  const columns = await knex(tableName).columnInfo();
  return auditSchema.fields.every(({ fieldname }) => !!columns[fieldname]);
}

export async function canAppendAuditLog(knex: Knex): Promise<boolean> {
  return (
    (await hasAuditLogColumns(knex)) &&
    (await knex.schema.hasTable('sqlite_sequence')) &&
    (await getAuditHead(knex)) !== null
  );
}

export async function appendAuditLog(
  trx: Knex.Transaction,
  schemaName: string,
  docName: string,
  action: AuditAction,
  before: unknown,
  after: unknown
): Promise<void> {
  const head = await getAuditHead(trx);
  if (!head) {
    throw new Error('Invalid audit log head');
  }
  await writeAuditRow(
    trx,
    // Do not fill the gap if a suffix was deleted. Verification will still
    // report the missing sequence after later documents append to the trail.
    head.nextSeq,
    head.hash,
    schemaName,
    docName,
    action,
    before,
    after
  );
}

type LedgerRow = {
  ordinal: string;
  account: string;
  debit: string | null;
  credit: string | null;
};

async function getTrialBalance(trx: Knex.Transaction) {
  if (!(await trx.schema.hasTable('AccountingLedgerEntry'))) {
    return [];
  }

  const totals = new Map<
    string,
    { debit: ExactDecimal; credit: ExactDecimal }
  >();
  const zero = decimalFromText(null);
  let precision = DEFAULT_MONEY_SCALE;
  let ordinal: string | undefined;
  while (true) {
    const query = trx('AccountingLedgerEntry')
      .select<LedgerRow[]>(
        'account',
        trx.raw('cast(rowid as text) as ordinal'),
        trx.raw('cast(debit as text) as debit'),
        trx.raw('cast(credit as text) as credit')
      )
      .where('reverted', false)
      .orderBy('rowid')
      .limit(batchSize);
    if (ordinal !== undefined) {
      void query.where('rowid', '>', ordinal);
    }
    const rows = await query;
    for (const row of rows) {
      const total = totals.get(row.account) ?? { debit: zero, credit: zero };
      total.debit = addDecimals(total.debit, decimalFromText(row.debit));
      total.credit = addDecimals(total.credit, decimalFromText(row.credit));
      totals.set(row.account, total);
      precision = Math.max(precision, total.debit.scale, total.credit.scale);
    }
    if (rows.length < batchSize) {
      break;
    }
    ordinal = rows[rows.length - 1].ordinal;
  }

  return [...totals.keys()].sort().map((account) => {
    const { debit, credit } = totals.get(account)!;
    return {
      account,
      debit: decimalToText(debit, precision),
      credit: decimalToText(credit, precision),
    };
  });
}

export async function initializeAuditLog(trx: Knex.Transaction): Promise<void> {
  const trialBalance = await getTrialBalance(trx);
  const trialBalanceHash = hashTrialBalance(trialBalance);
  await writeAuditRow(
    trx,
    1,
    genesisHash,
    tableName,
    anchorName,
    'insert',
    null,
    { trialBalance, trialBalanceHash }
  );
}

function isJsonText(value: unknown): value is string | null {
  if (value === null) {
    return true;
  }
  if (typeof value !== 'string') {
    return false;
  }
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function validAnchor(row: AuditLogRow): boolean {
  if (
    row.schemaName !== tableName ||
    row.docName !== anchorName ||
    row.action !== 'insert' ||
    row.before !== null ||
    row.after === null
  ) {
    return false;
  }

  const snapshot = JSON.parse(row.after) as Json;
  if (
    snapshot === null ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot)
  ) {
    return false;
  }

  const { trialBalance, trialBalanceHash } = snapshot;
  return (
    Array.isArray(trialBalance) &&
    trialBalanceHash === hashTrialBalance(trialBalance)
  );
}

function validRow(row: AuditLogRow, seq: number, prevHash: string): boolean {
  const { hash, ...payload } = row;
  return (
    row.seq === seq &&
    row.name === String(seq) &&
    row.prevHash === prevHash &&
    typeof row.timestamp === 'string' &&
    Number.isFinite(Date.parse(row.timestamp)) &&
    typeof row.user === 'string' &&
    row.user !== '' &&
    typeof row.schemaName === 'string' &&
    typeof row.docName === 'string' &&
    actions.has(row.action) &&
    isJsonText(row.before) &&
    isJsonText(row.after) &&
    (seq !== 1 || validAnchor(row)) &&
    hash === hashPayload(payload)
  );
}

export async function verifyAuditLog(knex: Knex): Promise<Verification> {
  if (
    !(await hasAuditLogColumns(knex)) ||
    !(await knex.schema.hasTable('sqlite_sequence'))
  ) {
    return { ok: false, brokenSeq: 1 };
  }
  // AUTOINCREMENT's sequence survives deletion of trailing audit rows.
  const tip = await knex<AuditLogRow>(tableName)
    .max('seq as head')
    .first<{ head: number | null; highWaterMark: number | null }>(
      knex.raw('(select seq from sqlite_sequence where name = ?) as ??', [
        tableName,
        'highWaterMark',
      ])
    );
  if (
    !tip ||
    tip.head === null ||
    tip.highWaterMark === null ||
    !Number.isSafeInteger(tip.head) ||
    !Number.isSafeInteger(tip.highWaterMark) ||
    tip.head < 1 ||
    tip.highWaterMark < 1
  ) {
    return { ok: false, brokenSeq: 1 };
  }

  let seq = 1;
  let prevHash = genesisHash;
  // Scan only through the captured head. New appends can proceed between
  // batches and will not affect verification of this prefix.
  const end = Math.min(tip.head, tip.highWaterMark);
  while (seq <= end) {
    const query = knex<AuditLogRow>(tableName)
      .where('seq', '<=', end)
      .orderBy('seq')
      .limit(batchSize);
    if (seq > 1) {
      void query.where('seq', '>', seq - 1);
    }
    const rows = await query;
    if (rows.length === 0) {
      return { ok: false, brokenSeq: seq };
    }
    for (const row of rows) {
      if (!validRow(row, seq, prevHash)) {
        return { ok: false, brokenSeq: seq };
      }
      prevHash = row.hash;
      seq += 1;
    }
    if (seq <= end) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return tip.head === tip.highWaterMark
    ? { ok: true, brokenSeq: null }
    : { ok: false, brokenSeq: seq };
}
