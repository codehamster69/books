/**
 * An "office computer" of the two-PC LAN simulation (see run.ts): connects
 * to the host like the app does, signs in, and bills. Prints one JSON line
 * per invoice: {ok, name} or {ok:false, error}, then `DONE`.
 *
 * Args: <host> <port> <sharingCode> <clientId> <user> <password> <count>
 */
import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { ModelNameEnum } from 'models/types';
import { initializeInstance } from 'src/utils/initialization';
import { DatabaseDemuxBase, DatabaseMethod } from 'utils/db/types';
import { LanClient } from '../../backend/lan/client';

const [host, port, sharingCode, client, user, password, count] =
  process.argv.slice(2);

const lan = new LanClient({
  host,
  port: Number(port),
  sharingCode,
  client,
  name: client,
  timeoutMs: 15_000,
});

class RemoteDemux extends DatabaseDemuxBase {
  async getSchemaMap() {
    return (await lan.request('schema')) as never;
  }
  createNewDatabase(): Promise<string> {
    throw new Error('not on a remote');
  }
  async connectToDatabase() {
    return (await lan.hello()).countryCode;
  }
  async call(method: DatabaseMethod, ...args: unknown[]) {
    return await lan.request('call', method, args);
  }
  async callBespoke(method: string, ...args: unknown[]) {
    return await lan.request('bespoke', method, args);
  }
  async callAuth(method: string, ...args: unknown[]) {
    return await lan.request('auth', method, args);
  }
}

const fyo = new Fyo({
  DatabaseDemux: RemoteDemux,
  AuthDemux: DummyAuthDemux,
  isTest: true,
  isElectron: false,
});

async function sell(quantity: number) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Buyer',
    account: 'Debtors',
    date: '2026-04-15',
    items: [{ item: 'Pen', quantity, rate: 100 }],
  });
  await doc.sync();
  await doc.submit();
  return doc.name!;
}

async function main() {
  await fyo.db.connectToDatabase('lan://sim');
  await fyo.db.login(user, password);
  await initializeInstance('lan://sim', false, 'in', fyo);
  console.log('SIGNED_IN');
  for (let i = 1; i <= Number(count); i++) {
    try {
      const name = await sell(i);
      console.log(JSON.stringify({ ok: true, name }));
    } catch (error) {
      console.log(
        JSON.stringify({ ok: false, error: String((error as Error).message) })
      );
      // Like a person: wait a moment, sign in again and carry on.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (process.env.LAN_SIM_RELOGIN !== '0') {
        try {
          await fyo.db.login(user, password);
        } catch {
          // host still away
        }
      }
    }
  }
  console.log('DONE');
  process.exit(0);
}

main().catch((error) => {
  console.log(JSON.stringify({ fatal: String(error) }));
  process.exit(1);
});
