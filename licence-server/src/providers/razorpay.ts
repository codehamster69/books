import { checkHmac, Payment } from '../issue';
import type { PaymentProvider } from './types';

/** Razorpay's payment entity, the fields used here. */
export interface RazorpayPayment {
  id: string;
  amount: number;
  currency: string;
  status: string;
  email?: string | null;
  created_at: number;
  notes?: Record<string, string> | unknown[];
}

export function fromRazorpay(p: RazorpayPayment): Payment {
  const statuses: Record<string, Payment['status']> = {
    captured: 'paid',
    refunded: 'refunded',
    failed: 'failed',
  };
  return {
    id: p.id,
    amount: p.amount,
    currency: p.currency,
    status: statuses[p.status] ?? 'pending',
    email: p.email ?? '',
    paidAt: p.created_at,
    fields: p.notes && !Array.isArray(p.notes) ? p.notes : {},
  };
}

/**
 * Secrets: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET.
 * Webhook event: payment.captured. Signature: hex HMAC-SHA256 of the raw
 * body with the webhook secret, in X-Razorpay-Signature.
 */
export const razorpay: PaymentProvider = {
  name: 'razorpay',

  async parseWebhook(rawBody, headers, env) {
    const signature = headers.get('X-Razorpay-Signature') ?? '';
    if (
      !(await checkHmac(
        rawBody,
        signature,
        env.RAZORPAY_WEBHOOK_SECRET ?? '',
        'hex'
      ))
    ) {
      return 'bad-signature';
    }
    const event = JSON.parse(rawBody) as {
      event: string;
      payload?: { payment?: { entity?: RazorpayPayment } };
    };
    const entity = event.payload?.payment?.entity;
    return event.event === 'payment.captured' && entity
      ? fromRazorpay(entity)
      : null;
  },

  async fetchPayment(id, env) {
    const response = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(id)}`,
      {
        headers: {
          Authorization: `Basic ${btoa(
            `${env.RAZORPAY_KEY_ID ?? ''}:${env.RAZORPAY_KEY_SECRET ?? ''}`
          )}`,
        },
      }
    );
    if (!response.ok) {
      throw new Error('Payment not found.');
    }
    return fromRazorpay((await response.json()) as RazorpayPayment);
  },
};
