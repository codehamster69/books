/**
 * Which client a database request is running for. The app's own window is
 * the local client; each computer connected over the LAN is another. Sign-in
 * and the audit user are kept per client, and the client is carried through
 * every await of a request by AsyncLocalStorage, so requests from different
 * computers can interleave safely.
 */
import { AsyncLocalStorage } from 'async_hooks';

export const LOCAL_CLIENT = 'local';

const storage = new AsyncLocalStorage<string>();

export function runAsClient<T>(client: string, operation: () => T): T {
  return storage.run(client, operation);
}

export function currentClient(): string {
  return storage.getStore() ?? LOCAL_CLIENT;
}
