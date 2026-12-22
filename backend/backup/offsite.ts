/**
 * Copies of the books kept away from this computer. The rules are the same
 * for every place a copy can go (a BackupTarget): how copies are named, how
 * many are kept, and how a company is brought back from one.
 */
import BetterSQLite3 from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import { checkDatabaseFile } from '../database/backups';
import { hashFile, packBackup, unpackBackup } from './archive';

export const ROOT_FOLDER = 'Ledra Backups';
const DAYS_KEPT = 14;
const MONTHS_KEPT = 12;

// <company>_<UTC time>_<origin>.books.db.gz, or .enc with a password
const COPY_NAME =
  /_(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z_([\da-f]{6})\.books\.db\.(gz|enc)$/;

export interface StoredFile {
  id: string;
  /** Company folder it is in */
  folder: string;
  name: string;
  size: number;
}

export interface BackupTarget {
  list(): Promise<StoredFile[]>;
  /** Stores the file and checks that what arrived is identical. */
  upload(folder: string, name: string, file: string): Promise<void>;
  download(id: string, file: string): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface OffsiteCopy extends StoredFile {
  company: string;
  date: string;
  /** The company file it was made from; see copyOrigin */
  origin: string;
  encrypted: boolean;
}

export interface Company {
  id: string;
  name: string;
}

export function safeFileName(name: string) {
  const safe = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, '');
  return safe || 'Company';
}

/** Null for a file that is not a company, or one not set up yet. */
export function readCompany(dbPath: string): Company | null {
  const db = BetterSQLite3(dbPath, { readonly: true });
  try {
    const get = (parent: string, fieldname: string) =>
      (
        db
          .prepare(
            'SELECT value FROM SingleValue WHERE parent = ? AND fieldname = ?'
          )
          .get(parent, fieldname) as { value?: string } | undefined
      )?.value;
    const id = get('SystemSettings', 'instanceId');
    const name = get('AccountingSettings', 'companyName');
    return id && name ? { id, name } : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * Marks copies by the company file they came from. A backup restored next to
 * the original is the same company with other books, so each file keeps its
 * own set of copies and neither can push out the other's.
 */
export function copyOrigin(computer: string, dbPath: string) {
  return createHash('sha256')
    .update(`${computer}\n${dbPath}`)
    .digest('hex')
    .slice(0, 6);
}

const folderSuffix = ({ id }: Company) => ` (${safeFileName(id)})`;

export function parseCopy(file: StoredFile): OffsiteCopy | null {
  const match = COPY_NAME.exec(file.name);
  if (!match) {
    return null;
  }
  const [, day, hour, minute, second, origin, kind] = match;
  return {
    ...file,
    company: file.name.slice(0, match.index),
    date: `${day}T${hour}:${minute}:${second}Z`,
    origin,
    encrypted: kind === 'enc',
  };
}

/** Every copy in the target, newest first. */
export async function listCopies(target: BackupTarget): Promise<OffsiteCopy[]> {
  return (await target.list())
    .map(parseCopy)
    .filter((copy): copy is OffsiteCopy => !!copy)
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Keeps the newest copy of each of the last 14 days that have one, and the
 * newest of each of the last 12 months. It counts days with copies rather
 * than calendar days, so nothing goes just because time passed or the clock
 * was wrong.
 */
export function selectExpiredCopies<T extends { date: string }>(copies: T[]) {
  const newest = [...copies].sort((a, b) => b.date.localeCompare(a.date));
  const keep = new Set<T>();
  for (const [length, limit] of [
    [10, DAYS_KEPT],
    [7, MONTHS_KEPT],
  ]) {
    const periods = new Set<string>();
    for (const copy of newest) {
      const period = copy.date.slice(0, length);
      if (!periods.has(period) && periods.size < limit) {
        periods.add(period);
        keep.add(copy);
      }
    }
  }
  return newest.filter((copy) => !keep.has(copy));
}

export interface StoreOptions {
  target: BackupTarget;
  /** Checked copy of the company file */
  snapshot: string;
  company: Company;
  origin: string;
  password?: string;
  now?: Date;
}

/** Returns the name the copy is stored under. */
export async function storeCopy(options: StoreOptions): Promise<string> {
  const { target, snapshot, company, origin, password } = options;
  const stamp = (options.now ?? new Date())
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/:/g, '-');
  const title = safeFileName(company.name);
  const name = `${title}_${stamp}_${origin}.books.db.${
    password ? 'enc' : 'gz'
  }`;

  // A renamed company stays in the folder it already has.
  const suffix = folderSuffix(company);
  const inFolder = (file: StoredFile) => file.folder.endsWith(suffix);
  const folder = (await target.list()).find(inFolder)?.folder ?? title + suffix;

  const archive = `${snapshot}.${password ? 'enc' : 'gz'}`;
  try {
    await packBackup(snapshot, archive, password);
    await target.upload(folder, name, archive);
  } finally {
    await fs.remove(archive);
  }

  // Only after the new copy is safe, and only copies of the same file.
  const own = (await listCopies(target)).filter(
    (copy) => inFolder(copy) && copy.origin === origin
  );
  if (!own.some((copy) => copy.name === name)) {
    throw new Error('The backup was stored but cannot be found again.');
  }
  for (const { id } of selectExpiredCopies(own)) {
    await target.remove(id);
  }
  return name;
}

/** Brings a copy back as a new company file. Never replaces a file. */
export async function restoreCopy(options: {
  fetch: (file: string) => Promise<void>;
  folder: string;
  password?: string;
}): Promise<string> {
  await fs.ensureDir(options.folder);
  const stage = await fs.mkdtemp(path.join(options.folder, '.ledra-restore-'));
  try {
    const archive = path.join(stage, 'archive');
    const database = path.join(stage, 'company.books.db');
    await options.fetch(archive);
    await unpackBackup(archive, database, options.password);
    checkDatabaseFile(
      database,
      'This backup file is damaged. Choose another one.'
    );
    const company = readCompany(database);
    if (!company) {
      throw new Error('This file is not a Ledra company.');
    }

    const title = safeFileName(company.name);
    for (let count = 1; ; count++) {
      const name = count === 1 ? title : `${title} (${count})`;
      const file = path.join(options.folder, `${name}.books.db`);
      try {
        // Claims the name; fails if there is already a file.
        await (await fs.promises.open(file, 'wx')).close();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          continue;
        }
        throw error;
      }
      await fs.rename(database, file);
      return file;
    }
  } finally {
    await fs.remove(stage);
  }
}

export interface LastCopy {
  /** Hash of the company file that was copied */
  hash: string;
  name: string;
}

export interface RunOptions {
  dbPath: string;
  computer: string;
  password?: string;
  lastCopy: (target: string) => LastCopy | undefined;
  targets: Record<string, BackupTarget>;
  /** Makes a checked copy of the company */
  snapshot: (dbPath: string, file: string) => Promise<void>;
  /** Folder for the copy while it is being sent */
  workFolder: string;
}

export type RunResult = LastCopy | { error: Error };

/** Copies one company to each target; one failing does not stop the rest. */
export async function runOffsite(
  options: RunOptions
): Promise<Record<string, RunResult>> {
  await fs.ensureDir(options.workFolder);
  const folder = await fs.mkdtemp(path.join(options.workFolder, 'copy-'));
  try {
    const snapshot = path.join(folder, 'company.books.db');
    await options.snapshot(options.dbPath, snapshot);
    const company = readCompany(snapshot);
    if (!company) {
      return {};
    }

    const hash = await hashFile(snapshot);
    const origin = copyOrigin(options.computer, options.dbPath);
    const results: Record<string, RunResult> = {};
    for (const [key, target] of Object.entries(options.targets)) {
      try {
        const last = options.lastCopy(key);
        // Look for the copy too: the user may have deleted it.
        const upToDate =
          last?.hash === hash &&
          (await target.list()).some(({ name }) => name === last.name);
        results[key] = {
          hash,
          name: upToDate
            ? last.name
            : await storeCopy({
                ...options,
                origin,
                target,
                snapshot,
                company,
              }),
        };
      } catch (error) {
        results[key] = { error: error as Error };
      }
    }
    return results;
  } finally {
    await fs.remove(folder);
  }
}
