import { createHash, randomBytes } from 'crypto';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import test from 'tape';
import { DriveTarget } from '../driveTarget';
import {
  accessTokens,
  DRIVE_SCOPE,
  SignInNeededError,
  signInToGoogle,
} from '../googleAuth';

interface Stored {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  data: Buffer;
}

/** Google Drive as documented, with faults to switch on. */
class FakeDrive {
  files: Stored[] = [];
  token = 'token-1';
  dropAfter = -1;
  corrupt = false;
  full = false;
  offline = 0;
  puts = 0;
  #uploads = new Map<string, Stored & { size: number }>();

  fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const headers = init.headers as Record<string, string>;
    const method = init.method ?? 'GET';
    if (this.offline > 0) {
      this.offline--;
      throw new TypeError('fetch failed');
    }
    if (headers.Authorization !== `Bearer ${this.token}`) {
      return this.#error(401, 'Invalid Credentials', 'authError');
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      if (this.full) {
        return this.#error(403, 'Quota exceeded', 'storageQuotaExceeded');
      }
      const id = `up${this.#uploads.size}`;
      const meta = JSON.parse(init.body as string) as Partial<Stored>;
      this.#uploads.set(id, {
        id,
        name: meta.name!,
        parents: meta.parents!,
        mimeType: 'application/octet-stream',
        data: Buffer.alloc(0),
        size: Number(headers['X-Upload-Content-Length']),
      });
      return new Response(null, {
        headers: { location: `https://upload.test/session/${id}` },
      });
    }
    if (url.pathname.startsWith('/session/')) {
      return this.#put(url.pathname.split('/')[2], headers, init.body);
    }
    if (url.pathname === '/drive/v3/files') {
      if (method === 'POST') {
        const meta = JSON.parse(init.body as string) as Partial<Stored>;
        const file = {
          id: `f${this.files.length}`,
          name: meta.name!,
          mimeType: meta.mimeType!,
          parents: meta.parents ?? ['root'],
          data: Buffer.alloc(0),
        };
        this.files.push(file);
        return Response.json({ id: file.id });
      }
      // Two per page
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      return Response.json({
        files: this.files.slice(from, from + 2).map((file) => ({
          ...file,
          data: undefined,
          size: String(file.data.length),
        })),
        ...(from + 2 < this.files.length && { nextPageToken: `${from + 2}` }),
      });
    }
    const id = url.pathname.split('/').at(-1);
    const file = this.files.find((f) => f.id === id);
    if (!file) {
      return this.#error(404, 'File not found', 'notFound');
    }
    if (method === 'DELETE') {
      this.files = this.files.filter((f) => f !== file);
      return new Response(null, { status: 204 });
    }
    return new Response(new Uint8Array(file.data));
  }) as unknown as typeof fetch;

  async #put(id: string, headers: Record<string, string>, body: unknown) {
    this.puts++;
    const upload = this.#uploads.get(id)!;
    const resume = () =>
      new Response(null, {
        status: 308,
        headers: upload.data.length
          ? { range: `bytes=0-${upload.data.length - 1}` }
          : {},
      });
    const range = /bytes (\d+)-/.exec(headers['Content-Range']);
    if (range) {
      if (Number(range[1]) !== upload.data.length) {
        return this.#error(400, 'Wrong range', 'badRequest');
      }
      let chunk = Buffer.from(body as Buffer);
      const drop = this.dropAfter >= 0;
      if (drop) {
        chunk = chunk.subarray(0, this.dropAfter);
        this.dropAfter = -1;
      }
      upload.data = Buffer.concat([upload.data, chunk]);
      if (drop) {
        throw new TypeError('fetch failed');
      }
    }
    if (upload.data.length < upload.size) {
      return resume();
    }
    if (this.corrupt) {
      upload.data[0] ^= 1;
    }
    this.files.push(upload);
    return Response.json({
      id,
      md5Checksum: createHash('md5').update(upload.data).digest('hex'),
    });
  }

  #error(status: number, message: string, reason: string) {
    return Response.json(
      { error: { message, errors: [{ reason }] } },
      {
        status,
      }
    );
  }
}

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-drive-'));
  const file = path.join(root, 'copy.gz');
  const data = randomBytes(19 * 1024 * 1024);
  await fs.writeFile(file, data);
  const google = new FakeDrive();
  let current = 'token-1';
  const target = new DriveTarget({
    token: (renew) => {
      if (renew) {
        current = google.token;
      }
      return Promise.resolve(current);
    },
    fetch: google.fetch,
    wait: () => Promise.resolve(),
  });
  return { root, file, data, google, target };
}

const messageOf = (promise: Promise<unknown>) =>
  promise.then(
    () => '',
    (error: Error) => error.message
  );

test('drive: stores in chunks, lists, downloads, removes', async (t) => {
  const { root, file, data, google, target } = await setup();
  await target.upload('Shop (1)', 'a.gz', file);
  await target.upload('Shop (1)', 'b.gz', file);
  t.equal(google.puts, 6, '8 MB chunks');
  t.equal(
    google.files.filter(({ mimeType }) => mimeType.includes('folder')).length,
    2,
    'folders are made once'
  );
  const files = await target.list();
  t.deepEqual(
    files.map(({ name, folder, size }) => [name, folder, size]),
    [
      ['a.gz', 'Shop (1)', data.length],
      ['b.gz', 'Shop (1)', data.length],
    ],
    'every page is read'
  );
  const out = path.join(root, 'out');
  await target.download(files[0].id, out);
  t.ok((await fs.readFile(out)).equals(data));
  await target.remove(files[0].id);
  await target.remove(files[0].id);
  t.equal((await target.list()).length, 1, 'removing twice is fine');
  await fs.remove(root);
});

test('drive: survives a dropped connection and an expired token', async (t) => {
  const { root, file, data, google, target } = await setup();
  google.dropAfter = 3 * 1024 * 1024;
  google.token = 'token-2';
  google.offline = 2;
  await target.upload('Shop (1)', 'a.gz', file);
  t.ok(google.files.at(-1)!.data.equals(data), 'the file arrived whole');
  await fs.remove(root);
});

test('drive: a bad copy and a full Drive are errors', async (t) => {
  const { root, file, google, target } = await setup();
  google.corrupt = true;
  t.match(
    await messageOf(target.upload('S (1)', 'a.gz', file)),
    /not the same/
  );
  t.equal((await target.list()).length, 0, 'the bad copy is removed');
  google.full = true;
  t.match(await messageOf(target.upload('S (1)', 'a.gz', file)), /is full/);
  google.offline = 99;
  t.match(await messageOf(target.list()), /cannot be reached/);
  await fs.remove(root);
});

test('google sign-in', async (t) => {
  const client = { id: 'client', secret: 'not-secret' };
  let challenge = '';
  let scope = DRIVE_SCOPE;
  const bodies: URLSearchParams[] = [];
  const google = ((_: string, init: RequestInit) => {
    const body = new URLSearchParams(init.body as string);
    bodies.push(body);
    return Promise.resolve(
      Response.json({ access_token: 'a', refresh_token: 'r', scope })
    );
  }) as unknown as typeof fetch;
  const signIn = (answer: string) =>
    signInToGoogle({
      client,
      fetch: google,
      openBrowser: async (url) => {
        const query = new URL(url).searchParams;
        challenge = query.get('code_challenge')!;
        t.equal(query.get('scope'), DRIVE_SCOPE);
        const back = query.get('redirect_uri')!;
        const stranger = await fetch(`${back}/?state=guess&code=evil`);
        t.equal(stranger.status, 404, 'a wrong state is ignored');
        await fetch(`${back}/?state=${query.get('state')!}&${answer}`);
      },
    });

  t.equal(await signIn('code=good'), 'r');
  t.equal(bodies[0].get('code'), 'good');
  t.equal(
    createHash('sha256')
      .update(bodies[0].get('code_verifier')!)
      .digest('base64url'),
    challenge,
    'PKCE matches'
  );
  t.match(await messageOf(signIn('error=access_denied')), /cancelled/);
  scope = 'openid';
  t.match(await messageOf(signIn('code=good')), /permission/);

  const stop = new AbortController();
  const waiting = signInToGoogle({
    client,
    signal: stop.signal,
    openBrowser: () => {
      stop.abort();
      return Promise.resolve();
    },
  });
  t.match(await messageOf(waiting), /cancelled/, 'can be cancelled');
});

test('google access tokens are reused, renewed, and may be revoked', async (t) => {
  let calls = 0;
  let revoked = false;
  const token = accessTokens({ id: 'client', secret: 's' }, 'r', (() => {
    calls++;
    return Promise.resolve(
      revoked
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : Response.json({ access_token: `t${calls}`, expires_in: 3600 })
    );
  }) as unknown as typeof fetch);
  t.equal(await token(), 't1');
  t.equal(await token(), 't1');
  t.equal(await token(true), 't2');
  revoked = true;
  const error = await token(true).catch((e: unknown) => e);
  t.ok(error instanceof SignInNeededError);
});
