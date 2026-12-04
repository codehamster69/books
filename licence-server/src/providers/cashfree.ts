/**
 * Cashfree Payments (PG API). Settings: CASHFREE_APP_ID and
 * CASHFREE_SECRET_KEY (secrets), CASHFREE_ENV = "sandbox" | "production".
 *
 * Flow: we create an order server-side with the exact amount, the browser
 * opens Cashfree's checkout with the returned payment_session_id, and
 * Cashfree confirms by webhook (signed with the secret key) and when we ask
 * for the order. Amounts are checked against our own order before any key
 * is issued, so nothing the browser sends can change the price.
 *
 * Docs: https://www.cashfree.com/docs/api-reference/payments/latest/orders/create
 * and .../payments/online/webhooks/signature-verification
 */
import { hmacBase64, sameText } from '../crypto.js';
import type { Env } from '../env.js';
import type { PaidOrder, PaymentProvider } from './types.js';

const API_VERSION = '2025-01-01';

function base(env: Env) {
  return env.CASHFREE_ENV === 'production'
    ? 'https://api.cashfree.com/pg'
    : 'https://sandbox.cashfree.com/pg';
}

function headers(env: Env): Record<string, string> {
  if (!env.CASHFREE_APP_ID || !env.CASHFREE_SECRET_KEY) {
    throw new Error(
      'Cashfree is not set up (CASHFREE_APP_ID / CASHFREE_SECRET_KEY).'
    );
  }
  return {
    'x-api-version': API_VERSION,
    'x-client-id': env.CASHFREE_APP_ID,
    'x-client-secret': env.CASHFREE_SECRET_KEY,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

const toPaise = (rupees: unknown) => Math.round(Number(rupees) * 100);

async function call(env: Env, path: string, init: RequestInit = {}) {
  const response = await fetch(`${base(env)}${path}`, {
    ...init,
    headers: headers(env),
  });
  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    throw new Error(
      `Cashfree ${path} failed (${response.status}): ${String(
        body.message ?? ''
      )}`
    );
  }
  return body;
}

export const cashfree: PaymentProvider = {
  name: 'cashfree',

  async createOrder(order, env) {
    const body = await call(env, '/orders', {
      method: 'POST',
      body: JSON.stringify({
        order_id: order.id,
        order_amount: order.amount / 100,
        order_currency: 'INR',
        customer_details: {
          customer_id: order.customer.id,
          customer_email: order.customer.email,
          customer_phone: order.customer.phone,
          customer_name: order.customer.name.slice(0, 100),
        },
        order_meta: {
          return_url: order.returnUrl,
          notify_url: order.notifyUrl,
        },
        order_note: order.note.slice(0, 200),
      }),
    });
    const session = String(body.payment_session_id ?? '');
    if (!session) {
      throw new Error('Cashfree did not return a payment session.');
    }
    return {
      session,
      checkout: {
        provider: 'cashfree',
        mode: env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox',
        paymentSessionId: session,
      },
    };
  },

  isTest: (env) => env.CASHFREE_ENV !== 'production',

  async fetchPaid({ id: orderId }, env) {
    const order = await call(env, `/orders/${encodeURIComponent(orderId)}`);
    if (order.order_status !== 'PAID') {
      return null;
    }
    const payments = (await call(
      env,
      `/orders/${encodeURIComponent(orderId)}/payments`
    )) as unknown as Record<string, unknown>[];
    const ok = (Array.isArray(payments) ? payments : []).find(
      (p) => p.payment_status === 'SUCCESS'
    );
    return {
      orderId: String(order.order_id),
      amount: toPaise(ok?.payment_amount ?? order.order_amount),
      currency: String(order.order_currency ?? 'INR'),
      ref: String(ok?.cf_payment_id ?? ''),
    };
  },

  async parseWebhook(rawBody, h, env) {
    const signature = h.get('x-webhook-signature') ?? '';
    const timestamp = h.get('x-webhook-timestamp') ?? '';
    if (!signature || !timestamp || !env.CASHFREE_SECRET_KEY) {
      return 'bad-signature';
    }
    const expected = await hmacBase64(
      timestamp + rawBody,
      env.CASHFREE_SECRET_KEY
    );
    if (!sameText(expected, signature)) {
      return 'bad-signature';
    }
    const event = JSON.parse(rawBody) as {
      type?: string;
      data?: {
        order?: { order_id?: string; order_currency?: string };
        payment?: {
          cf_payment_id?: string | number;
          payment_status?: string;
          payment_amount?: number;
          payment_currency?: string;
        };
      };
    };
    const payment = event.data?.payment;
    if (
      event.type !== 'PAYMENT_SUCCESS_WEBHOOK' ||
      payment?.payment_status !== 'SUCCESS'
    ) {
      return null;
    }
    const paid: PaidOrder = {
      orderId: String(event.data?.order?.order_id ?? ''),
      amount: toPaise(payment.payment_amount),
      currency: String(
        payment.payment_currency ?? event.data?.order?.order_currency ?? 'INR'
      ),
      ref: String(payment.cf_payment_id ?? ''),
    };
    return paid;
  },
};
