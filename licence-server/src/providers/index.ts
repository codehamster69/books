import { razorpay } from './razorpay';
import type { PaymentProvider } from './types';

/** Payment companies the server can use; PAYMENT_PROVIDER picks one. */
export const providers: Record<string, PaymentProvider> = { razorpay };

export function getProvider(name: string | undefined): PaymentProvider {
  const provider = providers[(name ?? '').toLowerCase()];
  if (!provider) {
    throw new Error(
      `PAYMENT_PROVIDER must be one of: ${Object.keys(providers).join(', ')}`
    );
  }
  return provider;
}
