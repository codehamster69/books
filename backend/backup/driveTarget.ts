/**
 * Backups in the user's own Google Drive. The app asks only for the
 * drive.file scope, so it can see the files it made and nothing else.
 * Google: https://developers.google.com/workspace/drive/api/guides
 */
import fs from 'fs-extra';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { hashFile } from './archive';
import { BackupTarget, ROOT_FOLDER, StoredFile } from './offsite';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const CHUNK = 8 * 1024 * 1024; // Google wants multiples of 256 KB
const ATTEMPTS = 4;

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  size?: string;
  md5Checksum?: string;
}

export interface DriveOptions {
  /** A valid access token; `renew` asks for a fresh one. */
  token: (renew?: boolean) => Promise<string>;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}

export class DriveTarget implements BackupTarget {
  readonly #token: DriveOptions['token'];
  readonly #fetch: typeof fetch;
  readonly #wait: (ms: number) => Promise<void>;

  constructor(options: DriveOptions) {
    this.#token = options.token;
    this.#fetch = options.fetch ?? fetch;
    this.#wait =
      options.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /** `accept` lists statuses the caller handles besides 2xx. */
  async #request(
    url: string,
    init: RequestInit & { headers?: Record<string, string> } = {},
    accept: number[] = [],
    attempts = ATTEMPTS
  ): Promise<Response> {
    let renew = false;
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined;
      let failure = 'Google Drive cannot be reached. Check the internet.';
      const token = await this.#token(renew);
      try {
        response = await this.#fetch(url, {
          signal: AbortSignal.timeout(5 * 60_000),
          ...init,
          headers: { ...init.headers, Authorization: `Bearer ${token}` },
        });
      } catch {
        // No connection: try again below.
      }

      if (response) {
        if (response.ok || accept.includes(response.status)) {
          return response;
        }
        const { message, reason } = await readError(response);
        if (reason === 'storageQuotaExceeded') {
          throw new Error('Your Google Drive is full. Free some space in it.');
        }
        failure = `Google Drive said: ${message}`;
        const expired = response.status === 401 && !renew;
        const busy =
          response.status >= 500 ||
          response.status === 429 ||
          /rateLimitExceeded/i.test(reason);
        if (!expired && !busy) {
          throw new Error(failure);
        }
        renew = response.status === 401;
      }

      if (attempt >= attempts) {
        throw new Error(failure);
      }
      await this.#wait(1000 * 2 ** (attempt - 1));
    }
  }

  async #all(): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken = '';
    do {
      const query = new URLSearchParams({
        q: 'trashed = false',
        spaces: 'drive',
        pageSize: '1000',
        fields: 'nextPageToken,files(id,name,mimeType,parents,size)',
        ...(pageToken && { pageToken }),
      });
      const page = (await (
        await this.#request(`${API}/files?${query.toString()}`)
      ).json()) as { files?: DriveFile[]; nextPageToken?: string };
      files.push(...(page.files ?? []));
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    return files;
  }

  async list(): Promise<StoredFile[]> {
    const all = await this.#all();
    const folders = new Map(
      all
        .filter(({ mimeType }) => mimeType === FOLDER_TYPE)
        .map(({ id, name }) => [id, name])
    );
    return all
      .filter(({ mimeType }) => mimeType !== FOLDER_TYPE)
      .map(({ id, name, parents, size }) => ({
        id,
        name,
        folder: folders.get(parents?.[0] ?? '') ?? '',
        size: Number(size ?? 0),
      }));
  }

  async #folder(all: DriveFile[], name: string, parent?: string) {
    const found = all.find(
      (file) =>
        file.mimeType === FOLDER_TYPE &&
        file.name === name &&
        (!parent || file.parents?.includes(parent))
    );
    if (found) {
      return found.id;
    }
    const response = await this.#request(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_TYPE,
        ...(parent && { parents: [parent] }),
      }),
    });
    return ((await response.json()) as DriveFile).id;
  }

  async upload(folder: string, name: string, file: string) {
    const all = await this.#all();
    const root = await this.#folder(all, ROOT_FOLDER);
    const parent = await this.#folder(all, folder, root);
    const { size } = await fs.stat(file);

    const start = await this.#request(
      `${UPLOAD}?uploadType=resumable&fields=id,md5Checksum`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/octet-stream',
          'X-Upload-Content-Length': String(size),
        },
        body: JSON.stringify({ name, parents: [parent] }),
      }
    );
    const session = start.headers.get('location');
    if (!session) {
      throw new Error('Google Drive did not start the upload.');
    }

    const stored = await this.#send(session, file, size);
    if (stored.md5Checksum !== (await hashFile(file, 'md5'))) {
      await this.remove(stored.id);
      throw new Error('The copy in Google Drive is not the same. Try again.');
    }
  }

  async #send(session: string, file: string, size: number) {
    const handle = await fs.promises.open(file, 'r');
    try {
      let offset = 0;
      let failures = 0;
      for (;;) {
        const chunk = Buffer.alloc(Math.min(CHUNK, size - offset));
        await handle.read(chunk, 0, chunk.length, offset);
        let response: Response;
        try {
          response = await this.#request(
            session,
            {
              method: 'PUT',
              headers: {
                'Content-Range': `bytes ${offset}-${
                  offset + chunk.length - 1
                }/${size}`,
              },
              body: chunk,
            },
            [308],
            1
          );
        } catch (error) {
          if (++failures >= ATTEMPTS) {
            throw error;
          }
          // Part of the chunk may have arrived: ask where to go on.
          await this.#wait(1000 * 2 ** failures);
          response = await this.#request(
            session,
            {
              method: 'PUT',
              headers: { 'Content-Range': `bytes */${size}` },
            },
            [308]
          );
        }
        if (response.status !== 308) {
          return (await response.json()) as DriveFile;
        }
        const received = /-(\d+)$/.exec(response.headers.get('range') ?? '');
        const next = received ? Number(received[1]) + 1 : 0;
        if (next > offset) {
          failures = 0;
        } else if (++failures >= ATTEMPTS) {
          throw new Error('Google Drive stopped accepting the upload.');
        }
        offset = next;
      }
    } finally {
      await handle.close();
    }
  }

  async download(id: string, file: string) {
    const response = await this.#request(
      `${API}/files/${encodeURIComponent(id)}?alt=media`
    );
    if (!response.body) {
      throw new Error('Google Drive sent an empty file.');
    }
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      fs.createWriteStream(file, { mode: 0o600 })
    );
  }

  async remove(id: string) {
    await this.#request(
      `${API}/files/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      [404]
    );
  }

  /** The address of the signed-in Google account. */
  async account(): Promise<string> {
    const response = await this.#request(
      `${API}/about?fields=user(emailAddress)`
    );
    const { user } = (await response.json()) as {
      user?: { emailAddress?: string };
    };
    return user?.emailAddress ?? '';
  }
}

async function readError(response: Response) {
  const text = await response.text().catch(() => '');
  try {
    const { error } = JSON.parse(text) as {
      error: { message?: string; errors?: { reason?: string }[] };
    };
    return {
      message: error.message ?? `error ${response.status}`,
      reason: error.errors?.[0]?.reason ?? '',
    };
  } catch {
    return { message: `error ${response.status}`, reason: '' };
  }
}
