/**
 * Ledra key server: a Cloudflare Worker with no database.
 *
 *   POST /razorpay/webhook  Razorpay `payment.captured` -> email the key
 *   GET  /key               customer enters payment id + email -> shows key
 *
 * Secrets (wrangler secret put ...): LICENCE_PRIVATE_KEY, LICENCE_PUBLIC_KEY,
 * RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET, and
 * optionally RESEND_API_KEY + MAIL_FROM for emailing keys.
 * Plain var: PLANS, JSON list of { name, amount (paise), months }.
 */
import { importPublicKey, signLicence } from '../../utils/licence';
import {
  buildLicence,
  Plan,
  RazorpayPayment,
  verifyWebhookSignature,
} from './issue';

export interface Env {
  LICENCE_PRIVATE_KEY: string;
  LICENCE_PUBLIC_KEY: string;
  RAZORPAY_KEY_ID: string;
  RAZORPAY_KEY_SECRET: string;
  RAZORPAY_WEBHOOK_SECRET: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  PLANS: string;
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function issueKey(env: Env, payment: RazorpayPayment) {
  const plans = JSON.parse(env.PLANS) as Plan[];
  const publicKey = await importPublicKey(env.LICENCE_PUBLIC_KEY);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    fromBase64Url(env.LICENCE_PRIVATE_KEY),
    { name: 'Ed25519' },
    false,
    ['sign']
  );
  const licence = await buildLicence(payment, plans, publicKey);
  return { licence, key: await signLicence(licence, privateKey) };
}

async function fetchPayment(env: Env, id: string): Promise<RazorpayPayment> {
  const response = await fetch(
    `https://api.razorpay.com/v1/payments/${encodeURIComponent(id)}`,
    {
      headers: {
        Authorization: `Basic ${btoa(
          `${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`
        )}`,
      },
    }
  );
  if (!response.ok) {
    throw new Error('Payment not found.');
  }
  return (await response.json()) as RazorpayPayment;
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
    }<form method="get"><p><label>Payment ID (from your Razorpay receipt, starts with pay_)<br><input name="payment_id" required style="width:100%"></label></p><p><label>Email used to pay<br><input name="email" type="email" required style="width:100%"></label></p><button>Show my key</button></form>`
  );

async function handleKeyPage(env: Env, url: URL) {
  const id = url.searchParams.get('payment_id')?.trim();
  const email = url.searchParams.get('email')?.trim().toLowerCase();
  if (!id || !email) {
    return form();
  }
  try {
    const payment = await fetchPayment(env, id);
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
  const signature = request.headers.get('X-Razorpay-Signature') ?? '';
  if (
    !(await verifyWebhookSignature(
      body,
      signature,
      env.RAZORPAY_WEBHOOK_SECRET
    ))
  ) {
    return new Response('bad signature', { status: 401 });
  }
  const event = JSON.parse(body) as {
    event: string;
    payload?: { payment?: { entity?: RazorpayPayment } };
  };
  const payment = event.payload?.payment?.entity;
  if (event.event !== 'payment.captured' || !payment) {
    return new Response('ignored');
  }
  try {
    const { key, licence } = await issueKey(env, payment);
    await emailKey(env, licence.email, key, licence.expires);
    return new Response('ok');
  } catch (error) {
    // 200 so Razorpay does not retry a payment that matches no plan;
    // the error shows in the Worker's logs.
    // eslint-disable-next-line no-console
    console.error(payment.id, (error as Error).message);
    return new Response('no key issued');
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/razorpay/webhook') {
      return handleWebhook(env, request);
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
