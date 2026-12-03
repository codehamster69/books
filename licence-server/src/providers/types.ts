import type { Payment } from '../issue';

/**
 * What the key server needs from a payment company. Adding one (Cashfree,
 * PayU, Stripe...) means one file implementing this and an entry in
 * providers/index.ts; the licence rules stay the same.
 */
export interface PaymentProvider {
  name: string;
  /**
   * Checks the webhook's signature and returns the paid payment it reports,
   * null for events that issue no key, or 'bad-signature'.
   */
  parseWebhook(
    rawBody: string,
    headers: Headers,
    env: Record<string, string | undefined>
  ): Promise<Payment | null | 'bad-signature'>;
  /** Looks a payment up by the id on the customer's receipt. */
  fetchPayment(
    id: string,
    env: Record<string, string | undefined>
  ): Promise<Payment>;
}
