import BetterSQLite3 from 'better-sqlite3';
import fs from 'fs-extra';
import path from 'path';

const DAY = 24 * 60 * 60 * 1000;
const SNAPSHOT_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/;
const MIGRATION_SNAPSHOT =
  /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?_\d{4}-\d{2}-\d{2}(?:_[\da-f-]{36})?$/;
const EXTENSION = '.books.db';

type RetainedKind = 'daily' | 'close';

export interface BackupInfo {
  name: string;
  date: string;
  size: number;
}

/**
 * Copies a company to `target` while it may be in use, and checks the copy.
 * A copy that fails the check is an error: keeping it would slowly push the
 * good copies out of the backup folder.
 */
export async function snapshotDatabase(dbPath: string, target: string) {
  // A writable handle lets SQLite clean up WAL sidecars when it is the
  // final connection, including after the safety snapshot during restore.
  const source = BetterSQLite3(dbPath, { fileMustExist: true });
  try {
    await source.backup(target);
  } finally {
    source.close();
  }
  checkDatabaseFile(
    target,
    'This company file is damaged, so no new backup was made. Your earlier backups are kept. Restore the latest one from Settings, System, Backups.'
  );
}

/** Throws `message` unless the file is a sound SQLite database. */
export function checkDatabaseFile(file: string, message: string) {
  let result: unknown;
  try {
    const db = BetterSQLite3(file, { readonly: true });
    try {
      result = db.pragma('quick_check', { simple: true });
    } finally {
      db.close();
    }
  } catch (error) {
    result = error;
  }
  if (result !== 'ok') {
    throw new Error(message, { cause: result });
  }
}

export function selectExpiredBackups(
  backups: { name: string; date: string; kind: RetainedKind }[]
): string[] {
  const newest = [...backups].sort((a, b) => b.date.localeCompare(a.date));
  return [
    ...newest.filter(({ kind }) => kind === 'daily').slice(14),
    ...newest.filter(({ kind }) => kind === 'close').slice(10),
  ].map(({ name }) => name);
}

export class CompanyBackups {
  readonly folder: string;
  readonly prefix: string;

  constructor(readonly dbPath: string) {
    this.folder = path.join(path.dirname(dbPath), 'backups');
    this.prefix = path.parse(dbPath).name.replace(/\.books$/, '') + '_';
  }

  async ensureFolder() {
    await fs.ensureDir(this.folder);
    if (!(await fs.lstat(this.folder)).isDirectory()) {
      throw new Error('The company backup folder must be a local directory.');
    }
  }

  async list(): Promise<BackupInfo[]> {
    if (!(await fs.pathExists(this.folder))) {
      return [];
    }

    await this.ensureFolder();
    const entries = await fs.readdir(this.folder, { withFileTypes: true });
    const backups = await Promise.all(
      entries
        .filter(({ name }) => this.#isBackupName(name))
        .filter((entry) => entry.isFile())
        .map(async ({ name }) => {
          const { mtime, size } = await fs.stat(path.join(this.folder, name));
          const stamp = this.#stamp(name);
          const date = SNAPSHOT_DATE.test(stamp)
            ? stamp.replace(/T(\d{2})-(\d{2})-/, 'T$1:$2:')
            : mtime.toISOString();
          return { name, date, size };
        })
    );

    return backups.sort((a, b) => b.date.localeCompare(a.date));
  }

  #stamp(name: string) {
    return name.slice(this.prefix.length, -EXTENSION.length);
  }

  #isBackupName(name: string) {
    if (!name.startsWith(this.prefix) || !name.endsWith(EXTENSION)) {
      return false;
    }
    const stamp = this.#stamp(name);
    return SNAPSHOT_DATE.test(stamp) || MIGRATION_SNAPSHOT.test(stamp);
  }

  async #kind(name: string): Promise<string | undefined> {
    try {
      return await fs.readFile(path.join(this.folder, name + '.kind'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  async dailyIfDue(now = new Date()) {
    // Only daily snapshots count: frequent on-close or manual backups must not
    // stop a daily one, or the 10 on-close slots could all fall on one day.
    let latest: BackupInfo | undefined;
    for (const backup of await this.list()) {
      if ((await this.#kind(backup.name)) === 'daily') {
        latest = backup;
        break;
      }
    }
    if (latest) {
      const date = new Date(latest.date);
      if (
        date.toDateString() === now.toDateString() ||
        now.getTime() - date.getTime() < DAY
      ) {
        return;
      }
    }
    await this.create('daily');
  }

  async create(kind?: RetainedKind) {
    await this.ensureFolder();
    let timestamp = Date.now();
    let file: string;
    do {
      const stamp = new Date(timestamp++).toISOString().replace(/:/g, '-');
      file = path.join(this.folder, this.prefix + stamp + EXTENSION);
    } while (await fs.pathExists(file));

    const pending = file + '.partial';
    const marker = file + '.kind';
    try {
      await snapshotDatabase(this.dbPath, pending);

      if (kind) {
        await fs.writeFile(marker, kind);
      } else {
        await fs.remove(marker);
      }
      await fs.rename(pending, file);
    } finally {
      await fs.remove(pending);
    }

    if (kind) {
      await this.#prune();
    }
  }

  async #prune() {
    const tracked: (BackupInfo & { kind: RetainedKind })[] = [];
    for (const backup of await this.list()) {
      const kind = await this.#kind(backup.name);
      if (kind === 'daily' || kind === 'close') {
        tracked.push({ ...backup, kind });
      }
    }

    for (const name of selectExpiredBackups(tracked)) {
      const file = path.join(this.folder, name);
      await fs.remove(file);
      await fs.remove(file + '.kind');
    }
  }

  async stageRestore(name: string, target: string) {
    if (!(await this.list()).some((backup) => backup.name === name)) {
      throw new Error('The selected backup does not belong to this company.');
    }

    await fs.copyFile(
      path.join(this.folder, name),
      target,
      fs.constants.COPYFILE_EXCL
    );
    checkDatabaseFile(
      target,
      'The selected backup failed the SQLite integrity check.'
    );
  }
}
