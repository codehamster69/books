/**
 * Pretend payments for a developer's machine (DEV_MODE=1 on localhost) and
 * the tests. The route that "pays" refuses to run anywhere else.
 */
import type { PaymentProvider } from './types.js';

export const fake: PaymentProvider = {
  name: 'fake',
  async createOrder(order) {
    return {
      session: `fake-${order.id}`,
      checkout: { provider: 'fake', url: `/api/dev/pay/${order.id}` },
    };
  },
  isTest: () => true,
  async fetchPaid() {
    return null;
  },
  async parseWebhook() {
    return 'bad-signature';
  },
};
