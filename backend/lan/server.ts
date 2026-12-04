/**
 * The host side of LAN sharing: a small HTTP server in the main process that
 * answers database requests from other computers for the company that is
 * open here. Each computer signs in with its own Ledra user, and requests
 * run as that computer's client, so roles, the audit log and the licence
 * check apply exactly as they do in this window.
 */
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { hostname } from 'os';
import type { DatabaseManager } from '../database/manager';
import { runAsClient } from '../database/requestContext';
import type { DatabaseMethod } from 'utils/db/types';
import type { BackendResponse } from 'utils/ipc/types';
import {
  deriveLanKey,
  LanHello,
  LanReply,
  LanRequest,
  LAN_MAX_BODY,
  LAN_MAX_CLOCK_SKEW_MS,
  seal,
  SealedBox,
  unseal,
} from './protocol';

export interface LanClientInfo {
  client: string;
  name: string;
  address: string;
  lastSeen: number;
  user?: string;
}

export interface LanServerOptions {
  manager: DatabaseManager;
  sharingCode: string;
  port: number;
  /** Interface to listen on; all of them by default */
  host?: string;
  appVersion?: string;
  /** How long a change request may wait for a change */
  changeWaitMs?: number;
}

const ONLINE_MS = 90_000;

async function respond(operation: () => unknown): Promise<BackendResponse> {
  try {
    return { data: await operation() };
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    return {
      error: {
        name: err?.name ?? 'Error',
        message: err?.message ?? String(error),
        stack: err?.stack,
        code: err?.code,
      },
    };
  }
}

export class LanServer {
  #options: LanServerOptions;
  #key: Buffer;
  #server?: Server;
  #nonces = new Map<string, number>();
  #clients = new Map<string, LanClientInfo>();
  #port = 0;

  constructor(options: LanServerOptions) {
    this.#options = options;
    this.#key = deriveLanKey(options.sharingCode);
  }

  get port() {
    return this.#port;
  }

  get isRunning() {
    return !!this.#server?.listening;
  }

  /** Computers that made a request in the last minute and a half */
  get clients(): LanClientInfo[] {
    const now = Date.now();
    return [...this.#clients.values()].filter(
      (info) => now - info.lastSeen < ONLINE_MS
    );
  }

  start(): Promise<number> {
    const server = createServer((request, response) => {
      void this.#handle(request, response);
    });
    // Change requests are held open for a while.
    server.keepAliveTimeout = 60_000;
    server.requestTimeout = 10 * 60_000;
    this.#server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#options.port, this.#options.host, () => {
        server.off('error', reject);
        const address = server.address();
        this.#port = typeof address === 'object' && address ? address.port : 0;
        resolve(this.#port);
      });
    });
  }

  async stop() {
    const server = this.#server;
    this.#server = undefined;
    for (const client of this.#clients.keys()) {
      this.#options.manager.signOutClient(client);
    }
    this.#clients.clear();
    if (!server) {
      return;
    }
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async #handle(request: IncomingMessage, response: ServerResponse) {
    if (request.method !== 'POST' || request.url !== '/rpc') {
      response.writeHead(404).end();
      return;
    }

    let body: string;
    try {
      body = await readBody(request);
    } catch {
      response.writeHead(413).end();
      return;
    }

    let message: LanRequest;
    try {
      message = unseal(this.#key, JSON.parse(body) as SealedBox) as LanRequest;
    } catch {
      // Slow down guessing; the code has about 99 bits anyway.
      await new Promise((resolve) => setTimeout(resolve, 500));
      response
        .writeHead(403, { 'Content-Type': 'text/plain' })
        .end('Wrong sharing code');
      return;
    }

    const problem = this.#checkFreshness(message);
    if (problem) {
      response.writeHead(400, { 'Content-Type': 'text/plain' }).end(problem);
      return;
    }

    this.#clients.set(message.client, {
      ...this.#clients.get(message.client),
      client: message.client,
      name: String(message.name ?? '').slice(0, 64),
      address: request.socket.remoteAddress ?? '',
      lastSeen: Date.now(),
    });

    this.#options.manager.setClientLicenceDenial(
      message.client,
      typeof message.licenceDenial === 'string'
        ? message.licenceDenial.slice(0, 500)
        : null
    );
    const result = await runAsClient(message.client, () =>
      respond(() => this.#dispatch(message))
    );
    const reply: LanReply = { nonce: message.nonce, response: result };
    response
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(seal(this.#key, reply)));
  }

  #checkFreshness(message: LanRequest): string | null {
    const now = Date.now();
    if (
      typeof message.client !== 'string' ||
      !message.client ||
      message.client === 'local' ||
      typeof message.nonce !== 'string'
    ) {
      return 'Malformed request';
    }
    if (
      typeof message.ts !== 'number' ||
      Math.abs(now - message.ts) > LAN_MAX_CLOCK_SKEW_MS
    ) {
      return 'The clocks of the two computers differ by more than five minutes';
    }
    for (const [nonce, seen] of this.#nonces) {
      if (now - seen > 2 * LAN_MAX_CLOCK_SKEW_MS) {
        this.#nonces.delete(nonce);
      }
    }
    if (this.#nonces.has(message.nonce)) {
      return 'Repeated request';
    }
    this.#nonces.set(message.nonce, now);
    return null;
  }

  async #dispatch(message: LanRequest): Promise<unknown> {
    const { manager } = this.#options;
    const args = Array.isArray(message.args) ? message.args : [];
    const method = String(message.method ?? '');
    switch (message.kind) {
      case 'hello':
        return await this.#hello();
      case 'schema':
        this.#assertOpen();
        return manager.getSchemaMap();
      case 'call':
        this.#assertOpen();
        if (method === 'close') {
          // The host decides when the company closes.
          return;
        }
        return await manager.call(method as DatabaseMethod, ...args);
      case 'bespoke':
        this.#assertOpen();
        return await manager.callBespoke(method, ...args);
      case 'auth': {
        this.#assertOpen(method !== 'status');
        const result = await manager.callAuth(method, ...args);
        this.#noteUser(message.client, method, result);
        return result;
      }
      case 'changes': {
        this.#assertOpen();
        const since = Number(args[0]) || 0;
        await manager.changes.wait(since, this.#options.changeWaitMs ?? 25_000);
        return manager.changes.since(since, message.client);
      }
      case 'bye':
        manager.signOutClient(message.client);
        this.#clients.delete(message.client);
        return null;
      default:
        throw new Error(`Unknown request ${String(message.kind)}`);
    }
  }

  #noteUser(client: string, method: string, result: unknown) {
    const info = this.#clients.get(client);
    if (!info) {
      return;
    }
    if (method === 'login') {
      info.user = (result as { username?: string } | null)?.username;
    } else if (method === 'logout') {
      info.user = undefined;
    }
  }

  #assertOpen(needsUsers = true) {
    const { manager } = this.#options;
    if (!manager.db?.knex) {
      throw new Error('The company is not open on the host computer.');
    }
    // Without users anyone with the code could change the books unnamed.
    if (needsUsers && !manager.hasUsers) {
      throw new Error(
        'Add Ledra users on the host computer before sharing this company.'
      );
    }
  }

  async #hello(): Promise<LanHello> {
    this.#assertOpen(false);
    const { manager } = this.#options;
    const rows = (await manager.db!.knex!('SingleValue')
      .select('value')
      .where({ parent: 'AccountingSettings', fieldname: 'companyName' })) as {
      value: string;
    }[];
    return {
      companyName: rows[0]?.value ?? '',
      countryCode: manager.countryCode ?? 'in',
      hostName: hostname(),
      appVersion: this.#options.appVersion ?? '',
    };
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > LAN_MAX_BODY) {
        reject(new Error('Too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    request.on('error', reject);
  });
}
