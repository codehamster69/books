import { env as testEnv } from 'cloudflare:test';
import { importPublicKey } from '../../utils/licence';
import worker from '../src/index';
import type { Env } from '../src/env';

export const env = testEnv as unknown as Env;
export const ORIGIN = 'http://localhost';

export interface CallOptions {
  method?: string;
  body?: unknown;
  cookie?: string;
  origin?: string | null;
  headers?: Record<string, string>;
  env?: Partial<Env>;
  base?: string;
}

export async function call(path: string, opts: CallOptions = {}) {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  const headers = new Headers(opts.headers);
  if (opts.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (opts.cookie) headers.set('Cookie', opts.cookie);
  const origin = opts.origin === undefined ? opts.base ?? ORIGIN : opts.origin;
  if (origin && method !== 'GET') headers.set('Origin', origin);
  const request = new Request(`${opts.base ?? ORIGIN}${path}`, {
    method,
    headers,
    body:
      opts.body === undefined
        ? undefined
        : typeof opts.body === 'string'
        ? opts.body
        : JSON.stringify(opts.body),
  });
  const response = await worker.fetch(request, { ...env, ...opts.env } as Env);
  const text = await response.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data, headers: response.headers };
}

let counter = 0;
export const uniqueEmail = (name = 'user') =>
  `${name}${++counter}${Date.now()}@example.com`;

/** Signs in through the real code flow and returns the cookie. */
export async function signIn(
  email: string,
  extra: { cookie?: string; totp?: string } = {}
) {
  // Tests sign in far more often than people do.
  await env.DB.prepare('DELETE FROM rate_limits').run();
  const start = await call('/api/auth/start', { body: { email } });
  if (start.status !== 200)
    throw new Error(`start failed: ${JSON.stringify(start.data)}`);
  const verify = await call('/api/auth/verify', {
    body: {
      email,
      code: start.data.devCode,
      ...(extra.totp ? { totp: extra.totp } : {}),
    },
    cookie: extra.cookie,
  });
  if (verify.status !== 200)
    throw new Error(`verify failed: ${JSON.stringify(verify.data)}`);
  const setCookie = verify.headers.get('Set-Cookie') ?? '';
  return setCookie.split(';')[0];
}

export const buyer = {
  business_name: 'Sharma Traders',
  gstin: '',
  state_code: '27',
  phone: '9876543210',
  address: 'Pune',
};

/** Creates an order and pays it with the fake provider. */
export async function buyAndPay(
  cookie: string,
  body: Record<string, unknown> = {}
) {
  const order = await call('/api/orders', {
    cookie,
    body: { kind: 'licence', plan_id: 'year', ...buyer, ...body },
  });
  if (order.status !== 200)
    throw new Error(`order failed: ${JSON.stringify(order.data)}`);
  const pay = await call(`/api/dev/pay/${order.data.order_id}`, {
    cookie,
    body: {},
  });
  return {
    orderId: order.data.order_id as string,
    total: order.data.total as number,
    pay,
  };
}

export const publicKey = () => importPublicKey(env.LICENCE_PUBLIC_KEY);

export async function signInAdmin() {
  return signIn('admin@example.com');
}
