/**
 * The file a backup is stored as away from this computer: the company file,
 * gzipped, and encrypted only when the user set a password. Without one,
 * any unzip tool gets the company file back, even without Ledra.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
} from 'crypto';
import fs from 'fs-extra';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import { createGunzip, createGzip } from 'zlib';

// Encrypted layout: magic, salt, iv, AES-256-GCM of the gzip, tag
const MAGIC = Buffer.from('LEDRABK1');
const SALT = 16;
const IV = 12;
const TAG = 16;
const HEADER = MAGIC.length + SALT + IV;

export class BackupPasswordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupPasswordError';
  }
}

const deriveKey = (password: string, salt: Buffer) =>
  promisify<string, Buffer, number, object, Buffer>(scrypt)(
    password.normalize('NFKC'),
    salt,
    32,
    { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
  );

export async function hashFile(file: string, algorithm = 'sha256') {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

export async function packBackup(
  database: string,
  archive: string,
  password?: string
) {
  if (!password) {
    await pipeline(
      fs.createReadStream(database),
      createGzip(),
      fs.createWriteStream(archive, { mode: 0o600 })
    );
    return;
  }

  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const cipher = createCipheriv(
    'aes-256-gcm',
    await deriveKey(password, salt),
    iv
  );
  const out = fs.createWriteStream(archive, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, salt, iv]));
  const appendTag = new Transform({
    transform: (chunk, _, done) => done(null, chunk),
    flush(done) {
      done(null, cipher.getAuthTag());
    },
  });
  await pipeline(
    fs.createReadStream(database),
    createGzip(),
    cipher,
    appendTag,
    out
  );
}

export async function unpackBackup(
  archive: string,
  database: string,
  password?: string
) {
  const { size } = await fs.stat(archive);
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  const handle = await fs.promises.open(archive, 'r');
  try {
    await handle.read(header, 0, HEADER, 0);
    if (size > HEADER + TAG) {
      await handle.read(tag, 0, TAG, size - TAG);
    }
  } finally {
    await handle.close();
  }

  const out = () => fs.createWriteStream(database, { mode: 0o600 });
  if (header.toString('latin1', 0, 15) === 'SQLite format 3') {
    await fs.copyFile(archive, database); // a copy from the backups folder
    return;
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    await pipeline(fs.createReadStream(archive), createGunzip(), out());
    return;
  }

  if (!password) {
    throw new BackupPasswordError('This backup needs its password.');
  }
  if (size <= HEADER + TAG) {
    throw new Error('This backup file is incomplete.');
  }
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    await deriveKey(password, salt),
    header.subarray(MAGIC.length + SALT)
  );
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      fs.createReadStream(archive, { start: HEADER, end: size - TAG - 1 }),
      decipher,
      createGunzip(),
      out()
    );
  } catch (error) {
    await fs.remove(database);
    const { code } = error as NodeJS.ErrnoException;
    if (code && !code.startsWith('Z_') && !code.startsWith('ERR_')) {
      throw error; // disk trouble, not the password
    }
    throw new BackupPasswordError(
      'The password is wrong, or the backup file is damaged.'
    );
  }
}
