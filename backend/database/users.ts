import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import { ForbiddenError, ValidationError } from 'fyo/utils/errors';
import type { Knex } from 'knex';
import type { Schema } from 'schemas/types';
import { getImpliedDoctypes, isPayrollDoctype } from 'utils/payrollDoctypes';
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

export const ROLE_TABLE = 'LedraRole';

export const roles = ['Admin', 'Accountant', 'Data Entry', 'Viewer'] as const;
export type BuiltInRole = typeof roles[number];
/** A built-in role, or the name of a custom role defined by an Admin. */
export type Role = BuiltInRole | (string & Record<never, never>);

/**
 * A role an Admin defines: the document types it may create and edit, and
 * whether it may submit and cancel them and see reports. Custom roles never
 * change settings or users.
 */
export interface CustomRole {
  name: string;
  doctypes: string[];
  canSubmit: boolean;
  reports: boolean;
}

/** Document types a custom role can be allowed to write. */
export const customRoleDoctypes = [
  'SalesInvoice',
  'PurchaseInvoice',
  'Payment',
  'JournalEntry',
  'SalesQuote',
  'SalesOrder',
  'PurchaseOrder',
  'Shipment',
  'PurchaseReceipt',
  'StockMovement',
  'Party',
  'Item',
  'PayRun',
];

/** What a custom role may write, with the records that go along with it. */
const getWritable = (permissions: CustomRole) =>
  new Set(permissions.doctypes.flatMap(getImpliedDoctypes));

export interface UserSession {
  username: string;
  displayName: string;
  role: Role;
  /** Set when the role is a custom role */
  permissions?: CustomRole;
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
  'PayrollSettings',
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
  if (!(await knex.schema.hasTable(ROLE_TABLE))) {
    await knex.schema.createTable(ROLE_TABLE, (table) => {
      table.text('name').primary();
      table.text('doctypes').notNullable();
      table.integer('canSubmit').notNullable().defaultTo(0);
      table.integer('reports').notNullable().defaultTo(0);
    });
  }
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

// ---------- custom roles ----------

interface RoleRow {
  name: string;
  doctypes: string;
  canSubmit: number;
  reports: number;
}

const toRole = (row: RoleRow): CustomRole => ({
  name: row.name,
  doctypes: JSON.parse(row.doctypes) as string[],
  canSubmit: !!row.canSubmit,
  reports: !!row.reports,
});

export const isBuiltInRole = (role: unknown): role is BuiltInRole =>
  roles.includes(role as BuiltInRole);

export async function listRoles(knex: Knex): Promise<CustomRole[]> {
  if (!(await knex.schema.hasTable(ROLE_TABLE))) {
    return [];
  }
  const rows = (await knex(ROLE_TABLE)
    .select('*')
    .orderBy('name')) as RoleRow[];
  return rows.map(toRole);
}

export async function getCustomRole(
  knex: Knex,
  name: string
): Promise<CustomRole | undefined> {
  if (isBuiltInRole(name) || !(await knex.schema.hasTable(ROLE_TABLE))) {
    return undefined;
  }
  const row = (await knex(ROLE_TABLE).where({ name }).first()) as
    | RoleRow
    | undefined;
  return row ? toRole(row) : undefined;
}

/** Adds or replaces a custom role. */
export async function saveRole(
  knex: Knex,
  values: {
    name: unknown;
    doctypes: unknown;
    canSubmit?: unknown;
    reports?: unknown;
  }
): Promise<CustomRole> {
  const name = typeof values.name === 'string' ? values.name.trim() : '';
  if (!/^[\w .-]{1,40}$/.test(name)) {
    throw new ValidationError(
      'Role name may use letters, digits, spaces, dot, dash and underscore (up to 40).'
    );
  }
  if (roles.some((role) => role.toLowerCase() === name.toLowerCase())) {
    throw new ValidationError(`"${name}" is a built-in role.`);
  }
  const doctypes = Array.isArray(values.doctypes)
    ? [...new Set(values.doctypes.map(String))]
    : [];
  const unknown = doctypes.filter((d) => !customRoleDoctypes.includes(d));
  if (unknown.length) {
    throw new ValidationError(
      `A custom role cannot write ${unknown.join(', ')}.`
    );
  }
  const row: RoleRow = {
    name,
    doctypes: JSON.stringify(doctypes),
    canSubmit: values.canSubmit ? 1 : 0,
    reports: values.reports ? 1 : 0,
  };
  await knex(ROLE_TABLE).insert(row).onConflict('name').merge();
  return toRole(row);
}

export async function deleteRole(knex: Knex, name: unknown): Promise<void> {
  const users = (await knex(USER_TABLE)
    .where({ role: String(name) })
    .count({ count: '*' })) as { count: number }[];
  if (Number(users[0].count)) {
    throw new ValidationError(
      `Users still have the role "${String(
        name
      )}". Give them another role first.`
    );
  }
  await knex(ROLE_TABLE)
    .where({ name: String(name) })
    .delete();
}

async function checkRole(knex: Knex, role: unknown): Promise<Role> {
  if (isBuiltInRole(role)) {
    return role;
  }
  if (typeof role === 'string' && (await getCustomRole(knex, role))) {
    return role;
  }
  throw new ValidationError(`Unknown role "${String(role)}".`);
}

/** The session for a user, with a custom role's permissions attached. */
export async function getSession(
  knex: Knex,
  user: { username: string; displayName: string; role: Role }
): Promise<UserSession> {
  const session: UserSession = {
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
  const permissions = await getCustomRole(knex, user.role);
  if (permissions) {
    session.permissions = permissions;
  }
  return session;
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
  const role = await checkRole(knex, values.role);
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
    update.role = await checkRole(knex, changes.role);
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
  const locked = () =>
    new ForbiddenError('Too many wrong passwords. Try again in a minute.');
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
    throw locked();
  }
  // Count the attempt before the slow check, in one statement that also
  // refuses a locked account: guesses sent all at once (over the LAN) would
  // otherwise all pass the test above before the first one is counted.
  const lockedUntil = new Date(now + LOCKOUT_MS).toISOString();
  const counted = await knex(USER_TABLE)
    .where({ username: row.username })
    .where((query) => {
      void query
        .whereNull('lockedUntil')
        .orWhere('lockedUntil', '<=', new Date(now).toISOString());
    })
    .update({
      failedAttempts: knex.raw('failedAttempts + 1'),
      lockedUntil: knex.raw(
        'case when failedAttempts + 1 >= ? then ? else null end',
        [MAX_FAILED_ATTEMPTS, lockedUntil]
      ),
    });
  if (!counted) {
    throw locked();
  }
  if (!(await verifyPassword(password, row.passwordHash))) {
    throw invalid();
  }
  await knex(USER_TABLE)
    .where({ username: row.username })
    .update({ failedAttempts: 0, lockedUntil: null });
  return await getSession(knex, row);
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

/**
 * Throws ForbiddenError when the role may not make this write. Pass the
 * permissions of a custom role; without them an unknown role may not write.
 */
export function checkWrite(
  role: Role,
  context: WriteContext,
  permissions?: CustomRole
): void {
  if (role === 'Admin' || isBookkeeping(context)) {
    return;
  }

  const { owner, schema, operation, values, before } = context;
  const deny = (what: string) => {
    throw new ForbiddenError(`${role} users cannot ${what}.`);
  };

  if (!isBuiltInRole(role)) {
    if (!permissions) {
      deny('change the books');
    }
    checkCustomWrite(permissions!, context, deny);
    return;
  }

  if (role === 'Viewer') {
    deny('change the books');
  }

  if (owner.isSingle && settingsSingles.has(owner.name)) {
    if (changedFields(values, before).length || operation !== 'update') {
      deny('change settings');
    }
    return;
  }

  // A print template is code: it runs in the window of whoever prints with
  // it, so only an Admin may change one.
  if (owner.name === 'PrintTemplate') {
    deny('change print templates');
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

/** Throws when the role may not see what people earn. */
export function checkRead(
  { role, permissions }: UserSession,
  schemaName: string
): void {
  if (!isPayrollDoctype(schemaName)) {
    return;
  }
  const allowed = isBuiltInRole(role)
    ? role === 'Admin' || role === 'Accountant'
    : !!permissions && getWritable(permissions).has(schemaName);
  if (!allowed) {
    throw new ForbiddenError(`${role} users cannot see payroll.`);
  }
}

/**
 * Throws when the role may not post to the ledger or update a posted
 * voucher's running state (what is outstanding, returned or delivered).
 * These writes follow a submit or cancel and don't pass through checkWrite.
 */
export function checkPosting(
  { role, permissions }: UserSession,
  /** Voucher type whose ledger entries are written, if any */
  ledgerFor?: string
): void {
  const allowed = isBuiltInRole(role)
    ? role === 'Admin' || role === 'Accountant'
    : !!permissions?.canSubmit &&
      (!ledgerFor || getWritable(permissions).has(ledgerFor));
  if (!allowed) {
    throw new ForbiddenError(`${role} users cannot post to the books.`);
  }
}

function checkCustomWrite(
  permissions: CustomRole,
  { owner, schema, operation, values, before }: WriteContext,
  deny: (what: string) => void
) {
  if (owner.isSingle && settingsSingles.has(owner.name)) {
    if (changedFields(values, before).length || operation !== 'update') {
      deny('change settings');
    }
    return;
  }
  if (owner.name === 'NumberSeries' && permissions.doctypes.length) {
    return;
  }
  if (!getWritable(permissions).has(owner.name)) {
    deny(`change ${owner.name}`);
  }
  if (permissions.canSubmit) {
    return;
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
