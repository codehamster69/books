import type { Env } from '../env.js';

/** What a payment company needs to start a checkout. */
export interface CheckoutRequest {
  /** Our order id (letters and digits only). */
  id: string;
  /** Paise, GST included. */
  amount: number;
  customer: { id: string; email: string; phone: string; name: string };
  /** Where the customer's browser comes back to after paying. */
  returnUrl: string;
  /** Where the provider sends its webhook. */
  notifyUrl: string;
  note: string;
}

/** A confirmed payment, in the same shape for every provider. */
export interface PaidOrder {
  orderId: string;
  /** Paise actually paid. */
  amount: number;
  currency: string;
  /** Provider's payment id, printed on the invoice. */
  ref: string;
  /** Provider's own order id, when known; must match the one we stored. */
  session?: string;
}

/**
 * What the key server needs from a payment company. Adding one (PayU,
 * PhonePe, Stripe...) means one file implementing this and an entry in
 * providers/index.ts; the licence rules stay the same.
 */
export interface PaymentProvider {
  name: string;
  /** Opens an order; `checkout` goes to the browser to start paying. */
  createOrder(
    order: CheckoutRequest,
    env: Env
  ): Promise<{ session: string; checkout: Record<string, unknown> }>;
  /** Test-mode keys or settings: payments are not real money. */
  isTest(env: Env): boolean;
  /**
   * Asks the provider whether the order is paid; null if not (yet).
   * `session` is what createOrder returned for it.
   */
  fetchPaid(
    order: { id: string; session: string },
    env: Env
  ): Promise<PaidOrder | null>;
  /** Whether a payment (PaidOrder.ref) was given back in full. */
  isRefunded?(ref: string, env: Env): Promise<boolean>;
  /**
   * Checks a webhook's signature and returns the payment it confirms, null
   * for events that need nothing, or 'bad-signature'.
   */
  parseWebhook(
    rawBody: string,
    headers: Headers,
    env: Env
  ): Promise<PaidOrder | null | 'bad-signature'>;
}
