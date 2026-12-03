/**
 * Ledra key server: a Cloudflare Worker.
 *
 *   POST /webhook        payment provider's "paid" webhook -> email the key
 *   GET  /key            customer enters payment id + email -> shows key
 *   POST /trial          app sends its hashed machine id -> signed record of
 *                        when this machine's trial began (one trial per machine)
 *
 * Keys need no database: the same payment always gives the same key. Only the
 * trial check keeps state, in the TRIALS KV namespace (hashed ids and dates).
 *
 * Secrets (wrangler secret put ...): LICENCE_PRIVATE_KEY, LICENCE_PUBLIC_KEY,
 * the provider's secrets (see providers/), and optionally RESEND_API_KEY +
 * MAIL_FROM for emailing keys.
 * Vars: PAYMENT_PROVIDER (e.g. "razorpay"), PLANS (JSON list of
 * { name, amount (paise), months }).
 */
import { importPublicKey, signLicence, signTrial } from '../../utils/licence';
import { buildLicence, Payment, Plan } from './issue';
import { getProvider } from './providers';

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface Env {
  LICENCE_PRIVATE_KEY: string;
  LICENCE_PUBLIC_KEY: string;
  PAYMENT_PROVIDER: string;
  PLANS: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  TRIALS?: KV;
  [secret: string]: unknown;
}

function secrets(env: Env): Record<string, string | undefined> {
  return env as unknown as Record<string, string | undefined>;
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function privateKey(env: Env) {
  return crypto.subtle.importKey(
    'pkcs8',
    fromBase64Url(env.LICENCE_PRIVATE_KEY),
    { name: 'Ed25519' },
    false,
    ['sign']
  );
}

async function issueKey(env: Env, payment: Payment) {
  const plans = JSON.parse(env.PLANS) as Plan[];
  const publicKey = await importPublicKey(env.LICENCE_PUBLIC_KEY);
  const licence = await buildLicence(payment, plans, publicKey);
  return { licence, key: await signLicence(licence, await privateKey(env)) };
}

async function emailKey(
  env: Env,
  to: string,
  key: string,
  expires: string | null
) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM || !to) {
    return;
  }
  const until = expires
    ? `It is valid until ${expires}.`
    : 'It does not expire.';
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to,
      subject: 'Your Ledra licence key',
      text: `Thank you for buying Ledra.\n\nOpen Ledra, go to Settings > Licence and paste this key:\n\n${key}\n\n${until}\n`,
    }),
  });
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(body: string, status = 200) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ledra licence key</title><body style="font-family:system-ui;max-width:40rem;margin:2rem auto;padding:0 1rem">${body}</body>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

const form = (message = '') =>
  page(
    `<h1>Get your Ledra licence key</h1>${
      message ? `<p style="color:#b91c1c">${escapeHtml(message)}</p>` : ''
    }<form method="get"><p><label>Payment ID (from your payment receipt)<br><input name="payment_id" required style="width:100%"></label></p><p><label>Email used to pay<br><input name="email" type="email" required style="width:100%"></label></p><button>Show my key</button></form>`
  );

async function handleKeyPage(env: Env, url: URL) {
  const id = url.searchParams.get('payment_id')?.trim();
  const email = url.searchParams.get('email')?.trim().toLowerCase();
  if (!id || !email) {
    return form();
  }
  try {
    const payment = await getProvider(env.PAYMENT_PROVIDER).fetchPayment(
      id,
      secrets(env)
    );
    if ((payment.email ?? '').toLowerCase() !== email) {
      return form('That payment ID and email do not match.');
    }
    const { key, licence } = await issueKey(env, payment);
    return page(
      `<h1>Your Ledra licence key</h1><p>Licensed to <b>${escapeHtml(
        licence.name
      )}</b>, ${escapeHtml(licence.plan)}, ${
        licence.expires ? `valid until ${licence.expires}` : 'no end date'
      }.</p><p>In Ledra, open Settings &gt; Licence and paste:</p><textarea readonly rows="6" style="width:100%;font-family:monospace">${escapeHtml(
        key
      )}</textarea>`
    );
  } catch (error) {
    return form((error as Error).message);
  }
}

async function handleWebhook(env: Env, request: Request) {
  const body = await request.text();
  const result = await getProvider(env.PAYMENT_PROVIDER).parseWebhook(
    body,
    request.headers,
    secrets(env)
  );
  if (result === 'bad-signature') {
    return new Response('bad signature', { status: 401 });
  }
  if (!result) {
    return new Response('ignored');
  }
  try {
    const { key, licence } = await issueKey(env, result);
    await emailKey(env, licence.email, key, licence.expires);
    return new Response('ok');
  } catch (error) {
    // 200 so the provider does not retry a payment that matches no plan;
    // the error shows in the Worker's logs.
    // eslint-disable-next-line no-console
    console.error(result.id, (error as Error).message);
    return new Response('no key issued');
  }
}

/** First time this (hashed) machine asked, signed so the app can trust it. */
async function handleTrial(env: Env, request: Request) {
  if (!env.TRIALS) {
    return new Response('trial check not set up', { status: 404 });
  }
  const { machine } = (await request.json().catch(() => ({}))) as {
    machine?: unknown;
  };
  if (typeof machine !== 'string' || !/^[\w-]{16,64}$/.test(machine)) {
    return new Response('bad machine id', { status: 400 });
  }
  let started = await env.TRIALS.get(machine);
  if (!started) {
    started = new Date().toISOString();
    await env.TRIALS.put(machine, started);
  }
  const token = await signTrial(
    { v: 1, machine, started },
    await privateKey(env)
  );
  return Response.json({ token });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (
      request.method === 'POST' &&
      (url.pathname === '/webhook' || url.pathname === '/razorpay/webhook')
    ) {
      return handleWebhook(env, request);
    }
    if (request.method === 'POST' && url.pathname === '/trial') {
      return handleTrial(env, request);
    }
    if (
      request.method === 'GET' &&
      (url.pathname === '/' || url.pathname === '/key')
    ) {
      return handleKeyPage(env, url);
    }
    return new Response('Not found', { status: 404 });
  },
};
