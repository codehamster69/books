import type { Env } from '../env';
import { cashfree } from './cashfree';
import { fake } from './fake';
import { razorpay } from './razorpay';
import type { PaymentProvider } from './types';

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
