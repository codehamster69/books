/**
 * The other side of LAN sharing: sends this computer's database requests to
 * the host and passes back its answers, which look exactly like the answers
 * the local database gives, so the rest of the app does not need to know the
 * company lives on another computer.
 */
import { request as httpRequest } from 'http';
import type { BackendResponse } from 'utils/ipc/types';
import type { ChangeBatch } from '../database/changeFeed';
import {
  deriveLanKey,
  LanHello,
  LanKind,
  LanReply,
  LanRequest,
  newNonce,
  seal,
  SealedBox,
  unseal,
} from './protocol';

export interface LanClientOptions {
  host: string;
  port: number;
  sharingCode: string;
  /** Stable id of this computer for this connection */
  client: string;
  /** Computer name shown on the host */
  name: string;
  timeoutMs?: number;
  /** Why this computer's licence forbids changes, or null */
  licenceDenial?: () => string | null;
}

export class LanConnectionError extends Error {
  name = 'LanConnectionError';
}

export class LanClient {
  #options: LanClientOptions;
  #key: Buffer;
  #polling = false;
  #seq?: number;

  constructor(options: LanClientOptions) {
    this.#options = options;
    this.#key = deriveLanKey(options.sharingCode);
  }

  get host() {
    return this.#options.host;
  }

  get port() {
    return this.#options.port;
  }

  async hello(): Promise<LanHello> {
    return (await this.request('hello')) as LanHello;
  }

  /** Throws the host's error as an error here. */
  async request(kind: LanKind, method?: string, args: unknown[] = []) {
    const response = await this.send(kind, method, args);
    if (response.error) {
      const error = new Error(response.error.message);
      error.name = response.error.name;
      throw error;
    }
    return response.data;
  }

  /** The host's answer, errors included, as the local IPC would give it. */
  async send(
    kind: LanKind,
    method?: string,
    args: unknown[] = [],
    timeoutMs = this.#options.timeoutMs ?? 60_000
  ): Promise<BackendResponse> {
    const message: LanRequest = {
      client: this.#options.client,
      name: this.#options.name,
      ts: Date.now(),
      nonce: newNonce(),
      kind,
      licenceDenial: this.#options.licenceDenial?.() ?? null,
      method,
      args,
    };
    const body = JSON.stringify(seal(this.#key, message));
    const { status, text } = await this.#post(body, timeoutMs);
    if (status === 403) {
      throw new LanConnectionError(
        'The sharing code is wrong. Check it on the host computer.'
      );
    }
    if (status !== 200) {
      throw new LanConnectionError(
        text || `The host computer answered with error ${status}.`
      );
    }

    let reply: LanReply;
    try {
      reply = unseal(this.#key, JSON.parse(text) as SealedBox) as LanReply;
    } catch {
      throw new LanConnectionError('The host computer sent a damaged answer.');
    }
    // A request echoed back carries the right nonce but no response.
    if (reply.nonce !== message.nonce || !reply.response) {
      throw new LanConnectionError('The host computer sent a stale answer.');
    }
    return reply.response;
  }

  #post(
    body: string,
    timeoutMs: number
  ): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: this.#options.host,
          port: this.#options.port,
          method: 'POST',
          path: '/rpc',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf-8'),
            })
          );
          res.on('error', reject);
        }
      );
      req.on('timeout', () => {
        req.destroy(
          new LanConnectionError('The host computer did not answer in time.')
        );
      });
      req.on('error', (error) => {
        reject(
          error instanceof LanConnectionError
            ? error
            : new LanConnectionError(
                `Cannot reach the host computer at ${this.#options.host}:${
                  this.#options.port
                }. Check that Ledra is open there with sharing on, and that both computers are on the same network.`
              )
        );
      });
      req.end(body);
    });
  }

  /**
   * Keeps asking the host for changes made by other computers and passes
   * them on. Stops when `stopPolling` is called.
   */
  startPolling(
    onChanges: (batch: ChangeBatch) => void,
    onError?: (error: unknown) => void
  ) {
    if (this.#polling) {
      return;
    }
    this.#polling = true;
    void this.#poll(onChanges, onError);
  }

  stopPolling() {
    this.#polling = false;
  }

  async #poll(
    onChanges: (batch: ChangeBatch) => void,
    onError?: (error: unknown) => void
  ) {
    let failures = 0;
    while (this.#polling) {
      try {
        const since = this.#seq ?? Number.MAX_SAFE_INTEGER;
        const batch = (await this.request('changes', undefined, [
          since,
        ])) as ChangeBatch;
        failures = 0;
        if (!this.#polling) {
          return;
        }
        const first = this.#seq === undefined;
        this.#seq = batch.seq;
        if (!first && (batch.reload || batch.changes.length)) {
          onChanges(batch);
        }
      } catch (error) {
        failures++;
        onError?.(error);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(30_000, 1000 * 2 ** failures))
        );
      }
    }
  }

  async close() {
    this.stopPolling();
    await this.send('bye', undefined, [], 5000).catch(() => undefined);
  }
}
