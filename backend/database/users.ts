import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import { ForbiddenError, ValidationError } from 'fyo/utils/errors';
import type { Knex } from 'knex';
import type { Schema } from 'schemas/types';
import type { FieldValueMap } from './types';

/**
 * Local users and roles, stored in the company file.
 *
 * Threat model: this keeps staff sharing one PC to the actions their role
 * allows. It does not protect against someone who can copy or open the
 * SQLite file directly; the audit log is what makes such edits detectable.
 *
 * The table is managed here, not as a schema doctype, so password hashes
 * never travel through the generic document API.
 */
export const USER_TABLE = 'LedraUser';

export const roles = ['Admin', 'Accountant', 'Data Entry', 'Viewer'] as const;
export type Role = typeof roles[number];

export interface UserSession {
  username: string;
  displayName: string;
  role: Role;
}

export interface UserInfo extends UserSession {
  active: boolean;
}

interface UserRow {
  username: string;
  displayName: string;
  passwordHash: string;
  role: Role;
  active: number;
  failedAttempts: number;
  lockedUntil: string | null;
}

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MS = 60_000;
const MIN_PASSWORD_LENGTH = 6;

/** Vouchers a Data Entry user may create and edit while they are drafts. */
export const dataEntryVouchers = new Set([
  'SalesInvoice',
  'PurchaseInvoice',
  'Payment',
  'JournalEntry',
  'SalesQuote',
  'Shipment',
  'PurchaseReceipt',
  'StockMovement',
]);

/** Settings only an Admin may change. */
export const settingsSingles = new Set([
  'AccountingSettings',
  'SystemSettings',
  'PrintSettings',
  'InventorySettings',
  'POSSettings',
  'Defaults',
  'ERPNextSyncSettings',
]);

/**
 * Singles the app itself writes while opening a company or tracking
 * onboarding, for every role: changing only these fields is not a settings
 * change.
 */
const bookkeepingFields: Record<string, Set<string> | 'all'> = {
  Misc: 'all',
  GetStarted: 'all',
  SystemSettings: new Set(['version', 'instanceId']),
};

const metaFields = new Set([
  'name',
  'created',
  'modified',
  'createdBy',
  'modifiedBy',
]);

// ---------- password hashing (scrypt) ----------

const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64 };

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      password.normalize('NFKC'),
      salt,
      SCRYPT.keylen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key))
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt);
  const { N, r, p } = SCRYPT;
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString(
    'base64'
  )}`;
}

export async function verifyPassword(
  password: string,
  stored: string
): Promise<boolean> {
  const [kind, N, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) {
    return false;
  }
  const expected = Buffer.from(hash, 'base64');
  const key = await new Promise<Buffer>((resolve, reject) => {
    scryptCallback(
      password.normalize('NFKC'),
      Buffer.from(salt, 'base64'),
      expected.length,
      { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 },
      (error, derived) => (error ? reject(error) : resolve(derived))
    );
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

// ---------- table ----------

export async function createUserTable(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(USER_TABLE)) {
    return;
  }
  await knex.schema.createTable(USER_TABLE, (table) => {
    table.text('username').primary();
    table.text('displayName').notNullable();
    table.text('passwordHash').notNullable();
    table.text('role').notNullable();
    table.integer('active').notNullable().defaultTo(1);
    table.integer('failedAttempts').notNullable().defaultTo(0);
    table.text('lockedUntil');
  });
}

export async function countUsers(knex: Knex): Promise<number> {
  if (!(await knex.schema.hasTable(USER_TABLE))) {
    return 0;
  }
  const [{ count }] = (await knex(USER_TABLE).count({
    count: '*',
  })) as { count: number }[];
  return Number(count);
}

function normalizeUsername(username: unknown): string {
  if (typeof username !== 'string' || !/^[\w.@-]{1,64}$/.test(username)) {
    throw new ValidationError(
      'Username may use letters, digits, dot, dash, underscore and @ (up to 64).'
    );
  }
  return username.toLowerCase();
}

function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(
      `Password must have at least ${MIN_PASSWORD_LENGTH} characters.`
    );
  }
  return password;
}

function checkRole(role: unknown): Role {
  if (!roles.includes(role as Role)) {
    throw new ValidationError(`Unknown role "${String(role)}".`);
  }
  return role as Role;
}

const toInfo = (row: UserRow): UserInfo => ({
  username: row.username,
  displayName: row.displayName,
  role: row.role,
  active: !!row.active,
});

export async function listUsers(knex: Knex): Promise<UserInfo[]> {
  const rows = (await knex(USER_TABLE)
    .select('*')
    .orderBy('username')) as UserRow[];
  return rows.map(toInfo);
}

export async function addUser(
  knex: Knex,
  values: {
    username: unknown;
    displayName?: unknown;
    password: unknown;
    role: unknown;
  }
): Promise<UserInfo> {
  const username = normalizeUsername(values.username);
  const password = checkPassword(values.password);
  const role = checkRole(values.role);
  if (await knex(USER_TABLE).where({ username }).first()) {
    throw new ValidationError(`User "${username}" already exists.`);
  }
  const row: UserRow = {
    username,
    displayName:
      typeof values.displayName === 'string' && values.displayName.trim()
        ? values.displayName.trim()
        : username,
    passwordHash: await hashPassword(password),
    role,
    active: 1,
    failedAttempts: 0,
    lockedUntil: null,
  };
  await knex(USER_TABLE).insert(row);
  return toInfo(row);
}

async function getRow(knex: Knex, username: unknown) {
  const row = (await knex(USER_TABLE)
    .where({ username: normalizeUsername(username) })
    .first()) as UserRow | undefined;
  if (!row) {
    throw new ValidationError('No such user.');
  }
  return row;
}

/** At least one active Admin must remain once users exist. */
async function assertAdminRemains(knex: Knex, changing: string) {
  const admins = (await knex(USER_TABLE)
    .where({ role: 'Admin', active: 1 })
    .whereNot({ username: changing })
    .count({ count: '*' })) as { count: number }[];
  if (Number(admins[0].count) === 0) {
    throw new ValidationError('At least one active Admin is required.');
  }
}

export async function updateUser(
  knex: Knex,
  username: unknown,
  changes: { displayName?: unknown; role?: unknown; active?: unknown }
): Promise<UserInfo> {
  const row = await getRow(knex, username);
  const update: Partial<UserRow> = {};
  if (typeof changes.displayName === 'string' && changes.displayName.trim()) {
    update.displayName = changes.displayName.trim();
  }
  if (changes.role !== undefined) {
    update.role = checkRole(changes.role);
  }
  if (changes.active !== undefined) {
    update.active = changes.active ? 1 : 0;
  }
  const losesAdmin =
    row.role === 'Admin' &&
    row.active &&
    ((update.role && update.role !== 'Admin') || update.active === 0);
  if (losesAdmin) {
    await assertAdminRemains(knex, row.username);
  }
  await knex(USER_TABLE).where({ username: row.username }).update(update);
  return toInfo({ ...row, ...update });
}

export async function setPassword(
  knex: Knex,
  username: unknown,
  password: unknown
): Promise<void> {
  const row = await getRow(knex, username);
  await knex(USER_TABLE)
    .where({ username: row.username })
    .update({
      passwordHash: await hashPassword(checkPassword(password)),
      failedAttempts: 0,
      lockedUntil: null,
    });
}

/**
 * Checks a login. Five wrong passwords in a row lock the account for a
 * minute; the counter is stored in the file, so restarting does not reset it.
 */
export async function authenticate(
  knex: Knex,
  username: unknown,
  password: unknown,
  now = Date.now()
): Promise<UserSession> {
  const invalid = () => new ForbiddenError('Wrong username or password.');
  if (typeof username !== 'string' || typeof password !== 'string') {
    throw invalid();
  }
  const row = (await knex(USER_TABLE)
    .where({ username: username.toLowerCase() })
    .first()) as UserRow | undefined;
  if (!row || !row.active) {
    throw invalid();
  }
  if (row.lockedUntil && Date.parse(row.lockedUntil) > now) {
    throw new ForbiddenError(
      'Too many wrong passwords. Try again in a minute.'
    );
  }
  if (!(await verifyPassword(password, row.passwordHash))) {
    const failedAttempts = row.failedAttempts + 1;
    await knex(USER_TABLE)
      .where({ username: row.username })
      .update({
        failedAttempts,
        lockedUntil:
          failedAttempts >= MAX_FAILED_ATTEMPTS
            ? new Date(now + LOCKOUT_MS).toISOString()
            : null,
      });
    throw invalid();
  }
  await knex(USER_TABLE)
    .where({ username: row.username })
    .update({ failedAttempts: 0, lockedUntil: null });
  return {
    username: row.username,
    displayName: row.displayName,
    role: row.role,
  };
}

// ---------- write permissions ----------

export interface WriteContext {
  schema: Schema;
  owner: Schema;
  operation: 'insert' | 'update' | 'delete' | 'rename';
  values: FieldValueMap;
  before: FieldValueMap | null;
}

const truthy = (value: unknown) => value === true || value === 1;

function changedFields(values: FieldValueMap, before: FieldValueMap | null) {
  return Object.keys(values).filter(
    (key) =>
      !metaFields.has(key) &&
      String(values[key] ?? '') !== String(before?.[key] ?? '')
  );
}

export function isBookkeeping({
  owner,
  values,
  before,
}: WriteContext): boolean {
  const allowed = bookkeepingFields[owner.name];
  if (!allowed) {
    return false;
  }
  return (
    allowed === 'all' ||
    changedFields(values, before).every((key) => allowed.has(key))
  );
}

/** Throws ForbiddenError when the role may not make this write. */
export function checkWrite(role: Role, context: WriteContext): void {
  if (role === 'Admin' || isBookkeeping(context)) {
    return;
  }

  const { owner, schema, operation, values, before } = context;
  const deny = (what: string) => {
    throw new ForbiddenError(`${role} users cannot ${what}.`);
  };

  if (role === 'Viewer') {
    deny('change the books');
  }

  if (owner.isSingle && settingsSingles.has(owner.name)) {
    if (changedFields(values, before).length || operation !== 'update') {
      deny('change settings');
    }
    return;
  }

  if (role === 'Accountant') {
    return;
  }

  // Data Entry: draft vouchers of permitted types, plus their number series.
  if (owner.name === 'NumberSeries') {
    return;
  }
  if (!dataEntryVouchers.has(owner.name)) {
    deny(`change ${owner.name}`);
  }
  if (before && (truthy(before.submitted) || truthy(before.cancelled))) {
    deny('change a submitted voucher');
  }
  if (
    !schema.isChild &&
    (truthy(values.submitted) || truthy(values.cancelled))
  ) {
    deny('submit or cancel vouchers');
  }
}
