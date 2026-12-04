import type { Env } from '../env.js';
import { cashfree } from './cashfree.js';
import { fake } from './fake.js';
import { razorpay } from './razorpay.js';
import type { PaymentProvider } from './types.js';

/** Payment companies the server can use; PAYMENT_PROVIDER picks one. */
export const providers: Record<string, PaymentProvider> = {
  razorpay,
  cashfree,
  fake,
};

export function getProvider(env: Env, devAllowed: boolean): PaymentProvider {
  const name = (env.PAYMENT_PROVIDER ?? '').toLowerCase();
  const provider = providers[name];
  if (!provider || (name === 'fake' && !devAllowed)) {
    throw new Error(
      `PAYMENT_PROVIDER must be one of: ${Object.keys(providers)
        .filter((p) => p !== 'fake')
        .join(', ')}`
    );
  }
  return provider;
}
