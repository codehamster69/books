/**
 * Copies of the books away from this computer: in the user's Google Drive,
 * and in a second folder. One setting covers every company opened here. A
 * copy is made once an hour while a company is open and changed, and when it
 * is closed. Sign-ins and passwords are kept in their own settings file,
 * encrypted with the system keychain where Electron offers it.
 */
import { randomBytes } from 'crypto';
import { app, dialog, safeStorage, shell } from 'electron';
import Store from 'electron-store';
import fs from 'fs-extra';
import path from 'path';
import { DriveTarget } from '../backend/backup/driveTarget';
import { FolderTarget } from '../backend/backup/folderTarget';
import {
  accessTokens,
  GoogleClient,
  SignInNeededError,
  signInToGoogle,
} from '../backend/backup/googleAuth';
import {
  BackupTarget,
  listCopies,
  OffsiteCopy,
  restoreCopy,
  runOffsite,
} from '../backend/backup/offsite';
import databaseManager from '../backend/database/manager';
import { emitMainProcessError } from '../backend/helpers';
import type { Main } from '../main';
import { suggestSyncFolders, SyncFolder } from './syncFolders';

const MINUTE = 60_000;
const COPY_EVERY = 60 * MINUTE;
const RETRY_AFTER = 10 * MINUTE;

export type OffsiteTarget = 'drive' | 'folder';

/** What happened last for one company in one place */
interface CompanyState {
  hash?: string;
  name?: string;
  /** When the copy there was last known to match the books */
  safeAt?: string;
  error?: string;
}

interface OffsiteStore {
  computer: string;
  folder?: string;
  drive?: { token: string; account: string };
  password?: string;
  companies: Record<string, Partial<Record<OffsiteTarget, CompanyState>>>;
}

export interface OffsiteStatus {
  /** This build can sign in to Google */
  driveAvailable: boolean;
  drive: null | { account: string; signInNeeded: boolean };
  folder: null | string;
  hasPassword: boolean;
  suggestions: SyncFolder[];
  busy: boolean;
  /** For the open company; empty when none is open */
  company: Partial<Record<OffsiteTarget, { safeAt?: string; error?: string }>>;
}

export type OffsiteSource = 'drive' | { folder: string } | { file: string };

const store = new Store<OffsiteStore>({
  name: 'offsite',
  defaults: { computer: '', companies: {} },
});

function protect(secret: string) {
  return safeStorage.isEncryptionAvailable()
    ? `enc:${safeStorage.encryptString(secret).toString('base64')}`
    : `raw:${secret}`;
}

function reveal(stored: string) {
  const value = stored.slice(4);
  return stored.startsWith('enc:')
    ? safeStorage.decryptString(Buffer.from(value, 'base64'))
    : value;
}

/** Names Ledra to Google; public by design. See docs/GOOGLE_DRIVE_BACKUP.md */
const GOOGLE_CLIENT_ID =
  '863662918321-kntnotpjqhe1e8q9ueribv95oani001h.apps.googleusercontent.com';

function googleClient(): GoogleClient | null {
  const secret = process.env.LEDRA_GOOGLE_CLIENT_SECRET;
  return secret ? { id: GOOGLE_CLIENT_ID, secret } : null;
}

export class OffsiteBackups {
  readonly #main: Main;
  readonly #restoreFolder: () => Promise<string>;
  readonly #workFolder = path.join(app.getPath('userData'), 'offsite');
  #queue: Promise<unknown> = Promise.resolve();
  #running = 0;
  #nextRun = new Map<string, number>();
  #drive?: DriveTarget;
  #signInNeeded = false;
  #signIn?: AbortController;

  constructor(main: Main, restoreFolder: () => Promise<string>) {
    this.#main = main;
    this.#restoreFolder = restoreFolder;
    if (!store.get('computer')) {
      store.set('computer', randomBytes(3).toString('hex'));
    }
    // Copies of the books left behind if the last run was cut short.
    void fs.remove(this.#workFolder).catch(emitMainProcessError);

    databaseManager.onCompanyClosed = (dbPath) => {
      this.#nextRun.delete(dbPath);
      if (this.#isOn) {
        void this.#copy(dbPath);
      }
    };
    setInterval(() => {
      const dbPath = this.#openCompany;
      if (
        dbPath &&
        this.#isOn &&
        !this.isBusy &&
        Date.now() >= (this.#nextRun.get(dbPath) ?? 0)
      ) {
        void this.#copy(dbPath);
      }
    }, MINUTE).unref();
  }

  get #openCompany() {
    const dbPath = databaseManager.db?.dbPath;
    return dbPath === ':memory:' ? undefined : dbPath;
  }

  get #isOn() {
    return !!store.get('folder') || !!store.get('drive');
  }

  get isBusy() {
    return this.#running > 0;
  }

  /** Waits for copies under way, but not for longer than `timeout`. */
  async settle(timeout: number) {
    await Promise.race([
      this.#queue,
      new Promise((resolve) => setTimeout(resolve, timeout)),
    ]);
  }

  async call(method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'status':
        return await this.status();
      case 'list':
        return await listCopies(this.#source(args[0] as OffsiteSource));
      case 'restore':
        return await this.#restore(
          args[0] as OffsiteSource,
          args[1] as OffsiteCopy | null,
          args[2] as string | undefined
        );
      case 'pickFolder':
        return await this.#pickFolder();
      case 'pickFile':
        return await this.#pickFile();
    }

    // Everything below changes how the books are protected.
    databaseManager.assertMayManageBackups();
    switch (method) {
      case 'run': {
        const dbPath = this.#openCompany;
        if (dbPath) {
          await this.#copy(dbPath);
        }
        break;
      }
      case 'connectDrive':
        await this.#connectDrive();
        break;
      case 'cancelSignIn':
        this.#signIn?.abort();
        break;
      case 'disconnectDrive':
        // The sign-in is only forgotten here: telling Google to cancel it
        // would also stop the backups of the user's other computers.
        store.delete('drive');
        this.#drive = undefined;
        this.#signInNeeded = false;
        this.#forget('drive');
        break;
      case 'setFolder':
        await this.#setFolder(args[0] as string | null);
        break;
      case 'setPassword':
        this.#setPassword(args[0] as string | null);
        break;
      default:
        throw new Error(`Unknown backup action ${method}`);
    }
    return await this.status();
  }

  async status(): Promise<OffsiteStatus> {
    const drive = store.get('drive');
    const dbPath = this.#openCompany;
    const company: OffsiteStatus['company'] = {};
    if (dbPath) {
      const states = store.get('companies')[dbPath] ?? {};
      for (const key of ['drive', 'folder'] as const) {
        const { safeAt, error } = states[key] ?? {};
        company[key] = { safeAt, error };
      }
    }
    return {
      driveAvailable: !!googleClient(),
      drive: drive
        ? { account: drive.account, signInNeeded: this.#signInNeeded }
        : null,
      folder: store.get('folder') ?? null,
      hasPassword: !!store.get('password'),
      suggestions: await suggestSyncFolders(),
      busy: this.isBusy,
      company,
    };
  }

  #driveTarget() {
    const drive = store.get('drive');
    const client = googleClient();
    if (!drive || !client) {
      throw new Error('Sign in to Google Drive first.');
    }
    this.#drive ??= new DriveTarget({
      token: accessTokens(client, reveal(drive.token)),
    });
    return this.#drive;
  }

  #copy(dbPath: string) {
    this.#running++;
    const run = this.#queue
      .then(() => this.#copyNow(dbPath))
      .catch(emitMainProcessError)
      .finally(() => {
        this.#running--;
      });
    this.#queue = run;
    return run;
  }

  async #copyNow(dbPath: string) {
    const targets: Partial<Record<OffsiteTarget, BackupTarget>> = {};
    const folder = store.get('folder');
    if (folder) {
      targets.folder = new FolderTarget(folder);
    }
    const failed = (key: OffsiteTarget, error: Error) => {
      this.#record(dbPath, key, { error: error.message });
      if (key === 'drive') {
        this.#signInNeeded = error instanceof SignInNeededError;
      }
    };

    let ok = true;
    if (store.get('drive') && googleClient()) {
      try {
        targets.drive = this.#driveTarget();
      } catch {
        // The keychain no longer opens the saved sign-in.
        ok = false;
        failed('drive', new SignInNeededError());
      }
    }

    const saved = store.get('companies')[dbPath] ?? {};
    try {
      const sealed = store.get('password');
      const results = await runOffsite({
        dbPath,
        computer: store.get('computer'),
        password: sealed && reveal(sealed),
        targets: targets as Record<string, BackupTarget>,
        lastCopy: (key) => {
          const { hash, name } = saved[key as OffsiteTarget] ?? {};
          return hash && name ? { hash, name } : undefined;
        },
        snapshot: (from, to) => databaseManager.snapshot(from, to),
        workFolder: this.#workFolder,
      });
      for (const [name, result] of Object.entries(results)) {
        const key = name as OffsiteTarget;
        if ('error' in result) {
          ok = false;
          failed(key, result.error);
          continue;
        }
        this.#record(dbPath, key, {
          ...result,
          safeAt: new Date().toISOString(),
          error: undefined,
        });
        if (key === 'drive') {
          this.#signInNeeded = false;
        }
      }
    } catch (error) {
      ok = false;
      for (const key of Object.keys(targets) as OffsiteTarget[]) {
        failed(key, error as Error);
      }
    }
    this.#nextRun.set(dbPath, Date.now() + (ok ? COPY_EVERY : RETRY_AFTER));
  }

  #record(dbPath: string, key: OffsiteTarget, state: CompanyState) {
    // Turned off or changed while the copy was being made
    if (!store.get(key)) {
      return;
    }
    const companies = store.get('companies');
    const company = companies[dbPath] ?? {};
    company[key] = { ...company[key], ...state };
    store.set('companies', { ...companies, [dbPath]: company });
  }

  /** The place changed, so nothing is known to be safe there. */
  #forget(key: OffsiteTarget) {
    const companies = store.get('companies');
    for (const company of Object.values(companies)) {
      delete company[key];
    }
    store.set('companies', companies);
    this.#nextRun.clear();
  }

  #copyOpenCompany() {
    const dbPath = this.#openCompany;
    if (dbPath && this.#isOn) {
      void this.#copy(dbPath);
    }
  }

  async #connectDrive() {
    const client = googleClient();
    if (!client) {
      throw new Error('This version of Ledra cannot sign in to Google Drive.');
    }
    this.#signIn?.abort();
    const signIn = new AbortController();
    this.#signIn = signIn;
    try {
      const token = await signInToGoogle({
        client,
        openBrowser: (url) => shell.openExternal(url),
        signal: signIn.signal,
      });
      const drive = new DriveTarget({ token: accessTokens(client, token) });
      const account = await drive.account();
      store.set('drive', { token: protect(token), account });
      this.#drive = drive;
      this.#signInNeeded = false;
      this.#forget('drive');
    } finally {
      if (this.#signIn === signIn) {
        this.#signIn = undefined;
      }
      this.#main.mainWindow?.show();
    }
    this.#copyOpenCompany();
  }

  async #setFolder(folder: string | null) {
    if (folder) {
      if (!path.isAbsolute(folder)) {
        throw new Error('Choose a folder.');
      }
      await fs.access(folder, fs.constants.W_OK).catch(() => {
        throw new Error('Ledra cannot save files in this folder.');
      });
      store.set('folder', folder);
    } else {
      store.delete('folder');
    }
    this.#forget('folder');
    this.#copyOpenCompany();
  }

  #setPassword(password: string | null) {
    if (password) {
      store.set('password', protect(password));
    } else {
      store.delete('password');
    }
    // So the newest copy uses the new password. Older ones keep theirs.
    this.#forget('drive');
    this.#forget('folder');
    this.#copyOpenCompany();
  }

  async #pickFolder(): Promise<string | null> {
    const { filePaths } = await dialog.showOpenDialog(this.#main.mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
    });
    return filePaths[0] ?? null;
  }

  async #pickFile(): Promise<string | null> {
    const { filePaths } = await dialog.showOpenDialog(this.#main.mainWindow!, {
      properties: ['openFile'],
      filters: [{ name: 'Ledra Backup', extensions: ['gz', 'enc', 'db'] }],
    });
    return filePaths[0] ?? null;
  }

  #source(source: OffsiteSource): BackupTarget {
    if (source === 'drive') {
      return this.#driveTarget();
    }
    if ('folder' in source) {
      return new FolderTarget(source.folder);
    }
    throw new Error('Choose where the backup is.');
  }

  async #restore(
    source: OffsiteSource,
    copy: OffsiteCopy | null,
    password?: string
  ) {
    const folder = await this.#restoreFolder();
    if (typeof source === 'object' && 'file' in source) {
      const { file } = source;
      return await restoreCopy({
        fetch: (target) => fs.copyFile(file, target),
        folder,
        password,
      });
    }
    if (!copy) {
      throw new Error('Choose a backup.');
    }
    const target = this.#source(source);
    return await restoreCopy({
      fetch: (file) => target.download(copy.id, file),
      folder,
      password,
    });
  }
}
