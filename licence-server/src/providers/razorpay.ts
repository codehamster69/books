/**
 * Razorpay (Orders API + Standard Checkout). Settings: RAZORPAY_KEY_ID,
 * RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET. Test keys start with
 * "rzp_test_"; the portal refuses real orders with them unless
 * ALLOW_SANDBOX=1.
 *
 * Flow: we create a Razorpay order for our exact amount (receipt = our order
 * id), the browser opens Checkout with that order id, and Razorpay confirms
 * with the `order.paid` webhook (HMAC-SHA256 of the raw body with the
 * webhook secret, hex, in X-Razorpay-Signature) and when we ask for the
 * order's payments. Amount, currency and Razorpay order id are checked
 * against our stored order before any key is issued.
 *
 * Docs: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps
 * and https://razorpay.com/docs/webhooks/validate-test
 */
import { hmacHex, sameText } from '../crypto.js';
import type { Env } from '../env.js';
import type { PaidOrder, PaymentProvider } from './types.js';

const API = 'https://api.razorpay.com/v1';

function auth(env: Env): string {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new Error(
      'Razorpay is not set up (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).'
    );
  }
  return `Basic ${btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`)}`;
}

async function call(env: Env, path: string, init: RequestInit = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: auth(env),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok) {
    throw new Error(
      `Razorpay ${path} failed (${response.status}): ${String(
        body.error?.description ?? ''
      )}`
    );
  }
  return body;
}

interface RzpPayment {
  id?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
}

function paidFrom(
  orderId: string,
  session: string,
  p: RzpPayment
): PaidOrder | null {
  if (p.status !== 'captured' || !p.id || p.order_id !== session) {
    return null;
  }
  return {
    orderId,
    amount: Number(p.amount),
    currency: String(p.currency ?? ''),
    ref: p.id,
    session,
  };
}

export const razorpay: PaymentProvider = {
  name: 'razorpay',

  isTest: (env) => !(env.RAZORPAY_KEY_ID ?? '').startsWith('rzp_live_'),

  async createOrder(order, env) {
    const body = await call(env, '/orders', {
      method: 'POST',
      body: JSON.stringify({
        amount: order.amount,
        currency: 'INR',
        receipt: order.id,
        notes: { ledra_order: order.id, item: order.note.slice(0, 200) },
      }),
    });
    const session = String(body.id ?? '');
    if (!session.startsWith('order_') || body.amount !== order.amount) {
      throw new Error('Razorpay did not open the order as asked.');
    }
    return {
      session,
      checkout: {
        provider: 'razorpay',
        key: env.RAZORPAY_KEY_ID,
        order_id: session,
        amount: order.amount,
        currency: 'INR',
        description: order.note.slice(0, 200),
        prefill: {
          name: order.customer.name.slice(0, 100),
          email: order.customer.email,
          contact: order.customer.phone,
        },
        returnUrl: order.returnUrl,
      },
    };
  },

  async fetchPaid({ id, session }, env) {
    if (!session?.startsWith('order_')) {
      return null;
    }
    const body = await call(
      env,
      `/orders/${encodeURIComponent(session)}/payments`
    );
    const items = (Array.isArray(body.items) ? body.items : []) as RzpPayment[];
    for (const p of items) {
      const paid = paidFrom(id, session, p);
      if (paid) return paid;
    }
    return null;
  },

  async isRefunded(ref, env) {
    if (!/^pay_\w+$/.test(ref)) {
      return false;
    }
    // Razorpay sets this status only once the whole amount is refunded.
    const p = (await call(env, `/payments/${ref}`)) as RzpPayment;
    return p.id === ref && p.status === 'refunded';
  },

  async parseWebhook(rawBody, h, env) {
    const signature = h.get('x-razorpay-signature') ?? '';
    if (!signature || !env.RAZORPAY_WEBHOOK_SECRET) {
      return 'bad-signature';
    }
    const expected = await hmacHex(rawBody, env.RAZORPAY_WEBHOOK_SECRET);
    if (!sameText(expected, signature)) {
      return 'bad-signature';
    }
    const event = JSON.parse(rawBody) as {
      event?: string;
      payload?: {
        order?: { entity?: { id?: string; receipt?: string } };
        payment?: { entity?: RzpPayment };
      };
    };
    if (event.event !== 'order.paid') {
      return null;
    }
    const order = event.payload?.order?.entity;
    const payment = event.payload?.payment?.entity;
    if (!order?.id || !order.receipt || !payment) {
      return null;
    }
    return paidFrom(order.receipt, order.id, payment);
  },
};
