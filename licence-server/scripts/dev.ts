/**
 * Local preview of the whole site: serves ../website/dist and sends the API
 * paths to the server code, with a local database file, pretend payments
 * and sign-in codes shown on screen. Never used in production.
 *
 *   (cd ../website && npm run build) && npm run dev   # http://localhost:8787
 */
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { createClient } from '@libsql/client';
import type { Env } from '../src/env';
import server from '../src/index';
import { migrate } from '../src/migrate';
import { libsqlDb } from '../src/sql';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = join(import.meta.dirname, '../../website/dist');
const API = /^\/(api\/|trial$|invoice\/|r\/)/;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json',
  '.xml': 'application/xml',
};

const pair = generateKeyPairSync('ed25519');
const DB = libsqlDb(createClient({ url: 'file:.dev.db' }));
await migrate(DB);
const env: Env = {
  DB,
  LICENCE_PRIVATE_KEY: pair.privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64url'),
  LICENCE_PUBLIC_KEY: pair.publicKey
    .export({ format: 'der', type: 'spki' })
    .subarray(12)
    .toString('base64url'),
  SESSION_SECRET: 'dev-only-session-secret-0123456789',
  SITE_URL: `http://localhost:${PORT}`,
  PAYMENT_PROVIDER: 'fake',
  ADMIN_EMAILS: 'admin@example.com',
  PLANS: '[{"id":"year","name":"Ledra (1 year)","price":399900,"months":12}]',
  GST_RATE: '18',
  SELLER:
    '{"name":"Dev Seller","gstin":"","state_code":"08","address":"Singhana, Rajasthan","email":"dev@example.com"}',
  INVOICE_PREFIX: 'LED',
  DEV_MODE: '1',
};

function staticFile(path: string): string | null {
  const clean = normalize(decodeURIComponent(path)).replace(
    /^(\.\.[/\\])+/,
    ''
  );
  for (const candidate of [clean, join(clean, 'index.html'), `${clean}.html`]) {
    const file = join(DIST, candidate);
    if (file.startsWith(DIST) && existsSync(file) && statSync(file).isFile()) {
      return file;
    }
  }
  return null;
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (API.test(url.pathname)) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const request = new Request(url, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await server.fetch(request, env);
    const headers: Record<string, string | string[]> = {};
    response.headers.forEach((v, k) => (headers[k] = v));
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }
  const file = staticFile(url.pathname) ?? join(DIST, '404.html');
  res.writeHead(
    file.endsWith('404.html') && url.pathname !== '/404' ? 404 : 200,
    {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    }
  );
  res.end(readFileSync(file));
}).listen(PORT, () => {
  console.log(`Ledra preview on http://localhost:${PORT}`);
});
