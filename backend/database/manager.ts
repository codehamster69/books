import BetterSQLite3 from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs-extra';
import { DatabaseError, ForbiddenError } from 'fyo/utils/errors';
import path from 'path';
import { DatabaseDemuxBase, DatabaseMethod } from 'utils/db/types';
import { getMapFromList } from 'utils/index';
import { Version } from 'utils/version';
import { getSchemas } from '../../schemas';
import {
  databaseMethodSet,
  emitMainProcessError,
  unlinkIfExists,
} from '../helpers';
import patches from '../patches';
import { canAppendAuditLog, clearAuditUsers, setAuditUser } from './auditLog';
import { ChangeFeed } from './changeFeed';
import { CompanyBackups, snapshotDatabase } from './backups';
import { BespokeQueries } from './bespoke';
import DatabaseCore from './core';
import { currentClient } from './requestContext';
import { runPatches } from './runPatch';
import { BespokeFunction, Patch, RawCustomField } from './types';
import {
  addUser,
  authenticate,
  checkPosting,
  checkRead,
  checkWrite,
  countUsers,
  createUserTable,
  deleteRole,
  getSession,
  listRoles,
  saveRole,
  isBookkeeping,
  listUsers,
  setPassword,
  updateUser,
  UserSession,
} from './users';

export class DatabaseManager extends DatabaseDemuxBase {
  db?: DatabaseCore;
  rawCustomFields: RawCustomField[] = [];
  #hasUsers = false;
  /** Signed-in user per client: this window, or a computer on the LAN */
  #sessions = new Map<string, UserSession>();
  /** Writes to the open company, for other computers on the LAN */
  readonly changes = new ChangeFeed();
  #clientLicenceDenials = new Map<string, string>();
  countryCode?: string;
  /**
   * Set by the main process: returns why the licence forbids changes, or
   * null. Reads and the app's own bookkeeping writes are never blocked, so
   * the books stay viewable and exportable without a licence.
   */
  licenceWriteDenial?: () => string | null;
  canBackUpAutomatically?: (dbPath: string) => Promise<boolean>;
  /** Told when a company file is closed, to copy it off this computer. */
  onCompanyClosed?: (dbPath: string) => void;
  #backupTimer?: NodeJS.Timeout;
  #backupRetryAt = 0;
  #companyOperation: Promise<unknown> = Promise.resolve();
  #pendingCompanyOperations = 0;

  get #session(): UserSession | undefined {
    return this.#sessions.get(currentClient());
  }

  set #session(session: UserSession | undefined) {
    if (session) {
      this.#sessions.set(currentClient(), session);
    } else {
      this.#sessions.delete(currentClient());
    }
  }

  get hasUsers() {
    return this.#hasUsers;
  }

  /** Sign out a LAN client, e.g. when sharing stops. */
  signOutClient(client: string) {
    this.#sessions.delete(client);
    this.#clientLicenceDenials.delete(client);
  }

  /** Why a LAN computer's own licence forbids changes, or null. */
  setClientLicenceDenial(client: string, denial: string | null) {
    if (denial) {
      this.#clientLicenceDenials.set(client, denial);
    } else {
      this.#clientLicenceDenials.delete(client);
    }
  }

  get hasOpenCompany() {
    return !!this.db || this.#pendingCompanyOperations > 0;
  }

  #withCompany<T>(operation: () => Promise<T>): Promise<T> {
    this.#pendingCompanyOperations++;
    const result = this.#companyOperation.then(operation).finally(() => {
      this.#pendingCompanyOperations--;
    });
    this.#companyOperation = result.catch(() => undefined);
    return result;
  }

  get #backups() {
    const dbPath = this.db?.dbPath;
    if (!dbPath || dbPath === ':memory:') {
      throw new DatabaseError('There is no company file open.');
    }
    return new CompanyBackups(dbPath);
  }

  listBackups() {
    return this.#withCompany(() => this.#backups.list());
  }

  backUpNow() {
    return this.#withCompany(() => this.#backups.create());
  }

  /** Makes a checked copy of a company, whether or not it is open. */
  snapshot(dbPath: string, target: string) {
    return this.#withCompany(() => snapshotDatabase(dbPath, target));
  }

  openBackupFolder() {
    return this.#withCompany(async () => {
      const backups = this.#backups;
      await backups.ensureFolder();
      return backups.folder;
    });
  }

  restoreBackup(name: string) {
    return this.#withCompany(async () => {
      if (this.#hasUsers && this.#session?.role !== 'Admin') {
        throw new ForbiddenError('Only an Admin can restore a backup.');
      }
      const backups = this.#backups;
      const { dbPath } = backups;
      const countryCode = await DatabaseCore.getCountryCode(dbPath);
      const stageDir = await fs.mkdtemp(
        path.join(path.dirname(dbPath), '.ledra-restore-')
      );
      const staged = path.join(stageDir, 'restore.books.db');
      try {
        await backups.stageRestore(name, staged);
        await fs.chmod(staged, (await fs.stat(dbPath)).mode & 0o777);
        await this.#close(false);
        try {
          await backups.create();
          for (const suffix of ['-wal', '-shm', '-journal']) {
            if (await fs.pathExists(dbPath + suffix)) {
              throw new DatabaseError(
                'Close other connections to this company before restoring.'
              );
            }
          }
          await fs.rename(staged, dbPath);
        } catch (error) {
          await this._connect(dbPath, countryCode);
          // Reinstall the users' write guard: a reopened company must not
          // accept writes from nobody.
          await this.#initUsers();
          this.#scheduleBackups();
          throw error;
        }
      } finally {
        await fs.remove(stageDir).catch(emitMainProcessError);
      }
    });
  }

  #scheduleBackups() {
    const db = this.db;
    this.#backupTimer = setInterval(() => {
      void this.#withCompany(async () => {
        if (db === this.db) {
          await this.#backUpDaily();
        }
      });
    }, 60_000);
    this.#backupTimer.unref();
  }

  async #backUpDaily() {
    const dbPath = this.db?.dbPath;
    if (
      dbPath &&
      Date.now() >= this.#backupRetryAt &&
      (await this.#allowsAutomaticBackup(dbPath))
    ) {
      await this.#backups.dailyIfDue().catch((error) => {
        // The timer runs every minute; don't repeat the message that often.
        this.#backupRetryAt = Date.now() + 60 * 60_000;
        emitMainProcessError(error);
      });
    }
  }

  async #allowsAutomaticBackup(dbPath: string) {
    try {
      return (
        dbPath !== ':memory:' && !!(await this.canBackUpAutomatically?.(dbPath))
      );
    } catch (error) {
      emitMainProcessError(error);
      return false;
    }
  }

  async #close(backUp: boolean) {
    this.#sessions.clear();
    this.#clientLicenceDenials.clear();
    clearAuditUsers();
    this.changes.reset();
    this.#hasUsers = false;
    this.#backupRetryAt = 0;
    if (this.#backupTimer) {
      clearInterval(this.#backupTimer);
      this.#backupTimer = undefined;
    }
    const db = this.db;
    delete this.db;
    if (!db?.knex) {
      return;
    }

    await db.close();
    if (backUp && (await this.#allowsAutomaticBackup(db.dbPath))) {
      await new CompanyBackups(db.dbPath)
        .create('close')
        .catch(emitMainProcessError);
    }
    if (backUp && db.dbPath !== ':memory:') {
      this.onCompanyClosed?.(db.dbPath);
    }
  }

  get #isInitialized(): boolean {
    return this.db !== undefined && this.db.knex !== undefined;
  }

  getSchemaMap() {
    if (this.#isInitialized) {
      return this.db?.schemaMap ?? getSchemas('-', this.rawCustomFields);
    }

    return getSchemas('-', this.rawCustomFields);
  }

  async createNewDatabase(dbPath: string, countryCode: string) {
    return this.#withCompany(async () => {
      await this.#close(true);
      await unlinkIfExists(dbPath);
      return this.#open(dbPath, countryCode);
    });
  }

  async connectToDatabase(dbPath: string, countryCode?: string) {
    return this.#withCompany(async () => {
      if (this.db && path.resolve(this.db.dbPath) === path.resolve(dbPath)) {
        return countryCode ?? DatabaseCore.getCountryCode(dbPath);
      }
      await this.#close(true);
      return this.#open(dbPath, countryCode);
    });
  }

  async #open(dbPath: string, countryCode?: string) {
    try {
      countryCode = await this._connect(dbPath, countryCode);
      await this.#migrate();
      await this.#initUsers();
    } catch (error) {
      await this.#close(false);
      throw error;
    }
    await this.#backUpDaily();
    this.#scheduleBackups();
    return countryCode;
  }

  async _connect(dbPath: string, countryCode?: string) {
    countryCode ??= await DatabaseCore.getCountryCode(dbPath);
    this.db = new DatabaseCore(dbPath);
    await this.db.connect();
    await this.setRawCustomFields();
    const schemaMap = getSchemas(countryCode, this.rawCustomFields);
    this.db.setSchemaMap(schemaMap);
    this.countryCode = countryCode;
    return countryCode;
  }

  async setRawCustomFields() {
    try {
      this.rawCustomFields = (await this.db?.knex?.(
        'CustomField'
      )) as RawCustomField[];
    } catch {}
  }

  async #migrate(): Promise<void> {
    if (!this.#isInitialized) {
      return;
    }

    const knex = this.db!.knex!;
    const hasAuditLog = await knex.schema.hasTable('AuditLog');
    const hasAuditMarker =
      hasAuditLog || (await knex.schema.hasTable('VoucherState'));
    if (hasAuditMarker && !(await canAppendAuditLog(knex))) {
      return;
    }

    const isFirstRun = await this.#getIsFirstRun();
    if (isFirstRun) {
      await this.db!.migrate();
    }

    await this.#executeMigration(hasAuditLog || isFirstRun);
  }

  async #executeMigration(hasAuditLog: boolean) {
    const version = await this.#getAppVersion();
    const patches = await this.#getPatchesToExecute(version, hasAuditLog);

    const hasPatches = !!patches.pre.length || !!patches.post.length;
    if (hasPatches) {
      await this.#createBackup();
    }

    await runPatches(patches.pre, this, version);
    await this.db!.migrate({
      pre: async () => {
        if (hasPatches) {
          return;
        }

        await this.#createBackup();
      },
    });
    await runPatches(patches.post, this, version);
  }

  async #getPatchesToExecute(
    version: string,
    hasAuditLog: boolean
  ): Promise<{ pre: Patch[]; post: Patch[] }> {
    if (this.db === undefined) {
      return { pre: [], post: [] };
    }

    const knex = this.db.knex!;
    const query = (
      (await knex.schema.hasTable('PatchRun'))
        ? await knex('PatchRun').select()
        : []
    ) as {
      name: string;
      version?: string;
      failed?: boolean;
    }[];

    const runPatchesMap = getMapFromList(query, 'name');
    /**
     * A patch is run only if:
     * - it hasn't run and was added in a future version
     *    i.e. app version is before patch added version
     * - it ran but failed in some other version (i.e fixed)
     */
    const filtered = patches
      .filter((p) => {
        if (hasAuditLog && p.beforeAuditOnly) {
          return false;
        }
        const exec = runPatchesMap[p.name];
        if (!exec && Version.lte(version, p.version)) {
          return true;
        }

        if (exec?.failed && (p.beforeAuditOnly || exec.version !== version)) {
          return true;
        }

        return false;
      })
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    return {
      pre: filtered.filter((p) => p.patch.beforeMigrate),
      post: filtered.filter((p) => !p.patch.beforeMigrate),
    };
  }

  async #initUsers() {
    const knex = this.db!.knex!;
    await createUserTable(knex);
    this.#hasUsers = (await countUsers(knex)) > 0;
    this.db!.writeGuard = (context) => {
      // The host's licence, and for a LAN computer its own licence too.
      const licenceDenial =
        this.licenceWriteDenial?.() ||
        this.#clientLicenceDenials.get(currentClient());
      if (licenceDenial && !isBookkeeping(context)) {
        throw new ForbiddenError(licenceDenial);
      }
      if (!this.#hasUsers) {
        return;
      }
      if (!this.#session) {
        throw new ForbiddenError('Sign in to change the books.');
      }
      checkWrite(this.#session.role, context, this.#session.permissions);
    };
  }

  /**
   * For writes that don't go through writeGuard: ledger posting, voucher
   * state and imports. Refuses them without a licence or the right role.
   */
  assertCanPost(ledgerFor?: string) {
    const licenceDenial =
      this.licenceWriteDenial?.() ||
      this.#clientLicenceDenials.get(currentClient());
    if (licenceDenial) {
      throw new ForbiddenError(licenceDenial);
    }
    if (!this.#hasUsers) {
      return;
    }
    if (!this.#session) {
      throw new ForbiddenError('Sign in to change the books.');
    }
    checkPosting(this.#session, ledgerFor);
  }

  /** Drops every session matching the test, on this and LAN computers. */
  #endSessions(matches: (session: UserSession, client: string) => boolean) {
    for (const [client, session] of this.#sessions) {
      if (matches(session, client)) {
        this.#sessions.delete(client);
      }
    }
  }

  #signOut() {
    this.#session = undefined;
    setAuditUser();
  }

  #assertSignedIn(method: string) {
    if (this.#hasUsers && !this.#session && method !== 'close') {
      throw new ForbiddenError('Sign in to open this company.');
    }
  }

  /** Backup settings and restoring are for Admins once there are users. */
  assertMayManageBackups() {
    if (this.#hasUsers && this.#session?.role !== 'Admin') {
      throw new ForbiddenError('Only an Admin can manage backups.');
    }
  }

  #assertAdmin() {
    if (this.#hasUsers && this.#session?.role !== 'Admin') {
      throw new ForbiddenError('Only an Admin can manage users.');
    }
  }

  /**
   * Sign-in and user management. Every other call is refused while the
   * company has users and nobody is signed in, and writes are checked against
   * the signed-in user's role in DatabaseCore's write path.
   */
  async callAuth(method: string, ...args: unknown[]): Promise<unknown> {
    if (!this.#isInitialized) {
      throw new DatabaseError('No company is open.');
    }
    const knex = this.db!.knex!;

    switch (method) {
      case 'status':
        return { hasUsers: this.#hasUsers, user: this.#session ?? null };
      case 'login': {
        this.#session = await authenticate(knex, args[0], args[1]);
        setAuditUser(this.#session.username);
        return this.#session;
      }
      case 'logout':
        this.#signOut();
        return null;
      case 'changePassword': {
        if (!this.#session) {
          throw new ForbiddenError('Sign in first.');
        }
        await authenticate(knex, this.#session.username, args[0]);
        await setPassword(knex, this.#session.username, args[1]);
        const current = currentClient();
        const { username } = this.#session;
        this.#endSessions(
          (session, client) =>
            session.username === username && client !== current
        );
        return null;
      }
      case 'listUsers':
        this.#assertAdmin();
        return await listUsers(knex);
      case 'addUser': {
        this.#assertAdmin();
        const values = (args[0] ?? {}) as Parameters<typeof addUser>[1];
        if (!this.#hasUsers && values.role !== 'Admin') {
          throw new ForbiddenError('The first user must be an Admin.');
        }
        const user = await addUser(knex, values);
        if (!this.#hasUsers) {
          // The first Admin is signed in, so the company stays open.
          this.#hasUsers = true;
          this.#session = await getSession(knex, user);
          setAuditUser(user.username);
        }
        return user;
      }
      case 'updateUser': {
        this.#assertAdmin();
        const user = await updateUser(
          knex,
          args[0],
          (args[1] ?? {}) as Parameters<typeof updateUser>[2]
        );
        // Every computer the user is signed in on sees the change.
        for (const [client, session] of this.#sessions) {
          if (session.username !== user.username) {
            continue;
          }
          if (user.active) {
            this.#sessions.set(client, await getSession(knex, user));
          } else {
            this.#sessions.delete(client);
          }
        }
        return user;
      }
      case 'listRoles':
        this.#assertAdmin();
        return await listRoles(knex);
      case 'saveRole': {
        this.#assertAdmin();
        const role = await saveRole(
          knex,
          (args[0] ?? {}) as Parameters<typeof saveRole>[1]
        );
        // Computers signed in with this role get the new rules at once.
        for (const session of this.#sessions.values()) {
          if (session.role === role.name) {
            session.permissions = role;
          }
        }
        return role;
      }
      case 'deleteRole':
        this.#assertAdmin();
        await deleteRole(knex, args[0]);
        return null;
      case 'resetPassword':
        this.#assertAdmin();
        await setPassword(knex, args[0], args[1]);
        // Whoever was using the old password has to sign in again.
        this.#endSessions(
          (session, client) =>
            session.username === String(args[0]).toLowerCase() &&
            client !== currentClient()
        );
        return null;
      default:
        throw new DatabaseError(`invalid auth function ${method}`);
    }
  }

  async call(method: DatabaseMethod, ...args: unknown[]) {
    if (method === 'close') {
      return this.#withCompany(() => this.#close(true));
    }

    if (!this.#isInitialized || !databaseMethodSet.has(method)) {
      return;
    }

    this.#assertSignedIn(method);
    if (this.#hasUsers && this.#session) {
      checkRead(this.#session, String(args[0] ?? ''));
    }

    // @ts-ignore
    const result = (await this.db[method](...args)) as unknown;
    this.#recordChange(method, args);
    return result;
  }

  #recordChange(method: DatabaseMethod, args: unknown[]) {
    const schemaName = String(args[0] ?? '');
    const isSingle = !!this.db?.schemaMap[schemaName]?.isSingle;
    const push = (name: unknown) =>
      this.changes.push(
        schemaName,
        isSingle ? schemaName : String(name ?? ''),
        currentClient()
      );
    switch (method) {
      case 'insert':
      case 'update':
        push((args[1] as { name?: unknown } | undefined)?.name);
        break;
      case 'delete':
        push(args[1]);
        break;
      case 'rename':
        push(args[1]);
        push(args[2]);
        break;
      case 'deleteAll':
        push('');
        break;
    }
  }

  async callBespoke(method: string, ...args: unknown[]): Promise<unknown> {
    if (!this.#isInitialized) {
      return;
    }

    this.#assertSignedIn(method);
    if (!BespokeQueries.hasOwnProperty(method)) {
      throw new DatabaseError(`invalid bespoke db function ${method}`);
    }

    if (method === 'postLedgerEntries') {
      this.assertCanPost(String(args[0]));
    } else if (method === 'updateVoucherState') {
      this.assertCanPost();
    }

    const queryFunction: BespokeFunction =
      BespokeQueries[method as keyof BespokeFunction];
    return await queryFunction(this.db!, ...args);
  }

  async #getIsFirstRun(): Promise<boolean> {
    const knex = this.db?.knex;
    if (!knex) {
      return true;
    }

    return !(await knex.schema.hasTable('SingleValue'));
  }

  async #createBackup() {
    const { dbPath } = this.db ?? {};
    if (
      !dbPath ||
      process.env.IS_TEST ||
      (this.canBackUpAutomatically &&
        !(await this.#allowsAutomaticBackup(dbPath)))
    ) {
      return;
    }

    const backupPath = await this.#getBackupFilePath();
    if (!backupPath) {
      return;
    }

    const db = this.getDriver();
    try {
      await db?.backup(backupPath);
    } finally {
      db?.close();
    }
  }

  async #getBackupFilePath() {
    const { dbPath } = this.db ?? {};
    if (dbPath === ':memory:' || !dbPath) {
      return null;
    }

    let fileName = path.parse(dbPath).name;
    if (fileName.endsWith('.books')) {
      fileName = fileName.slice(0, -6);
    }

    const backupFolder = path.join(path.dirname(dbPath), 'backups');
    const date = new Date().toISOString().split('T')[0];
    const version = await this.#getAppVersion();
    const prefix = `${fileName}_${version}_${date}`;
    await fs.ensureDir(backupFolder);
    const datedBackup = path.join(backupFolder, `${prefix}.books.db`);
    if (!(await fs.pathExists(datedBackup))) {
      return datedBackup;
    }

    return path.join(backupFolder, `${prefix}_${randomUUID()}.books.db`);
  }

  async #getAppVersion(): Promise<string> {
    const knex = this.db?.knex;
    if (!knex) {
      return '0.0.0';
    }

    const query = await knex('SingleValue')
      .select('value')
      .where({ fieldname: 'version', parent: 'SystemSettings' });
    const value = (query[0] as undefined | { value: string })?.value;
    return value || '0.0.0';
  }

  getDriver() {
    const { dbPath } = this.db ?? {};
    if (!dbPath) {
      return null;
    }

    return BetterSQLite3(dbPath, { readonly: true });
  }
}

export default new DatabaseManager();
