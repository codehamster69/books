/**
 * The "host computer" of the two-PC LAN simulation (see run.ts): opens or
 * creates a company file and shares it on all interfaces, as the app's main
 * process does. Prints `READY <port>` once listening.
 *
 * Args: <dbPath> <port> <sharingCode>
 */
import fs from 'fs';
import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { ModelNameEnum } from 'models/types';
import setupInstance from 'src/setup/setupInstance';
import { initializeInstance } from 'src/utils/initialization';
import { getTestSetupWizardOptions } from 'tests/helpers';
import { DatabaseManager } from '../../backend/database/manager';
import { LanServer } from '../../backend/lan/server';

const [dbPath, portArg, sharingCode] = process.argv.slice(2);

async function main() {
  const manager = new DatabaseManager();
  const Demux = function () {
    return manager;
  } as unknown as typeof DatabaseManager;
  const host = new Fyo({
    DatabaseDemux: Demux,
    AuthDemux: DummyAuthDemux,
    isTest: true,
    isElectron: false,
  });

  if (fs.existsSync(dbPath)) {
    // As the host's own window does when the company is opened again: the
    // owner signs in and the app initialises the company.
    const countryCode = await host.db.connectToDatabase(dbPath);
    await host.db.login('owner', 'owner-pass-1');
    await initializeInstance(dbPath, false, countryCode, host);
  } else {
    await setupInstance(dbPath, getTestSetupWizardOptions(), host);
    for (const [username, password, role] of [
      ['owner', 'owner-pass-1', 'Admin'],
      ['clerk1', 'clerk-pass-1', 'Accountant'],
      ['clerk2', 'clerk-pass-2', 'Accountant'],
    ]) {
      await manager.callAuth('addUser', { username, password, role });
    }
    await host.doc
      .getNewDoc(ModelNameEnum.Party, { name: 'Buyer', role: 'Customer' })
      .sync();
    await host.doc
      .getNewDoc(ModelNameEnum.Item, { name: 'Pen', rate: 100 })
      .sync();
  }

  const server = new LanServer({
    manager,
    sharingCode,
    port: Number(portArg),
    changeWaitMs: 2000,
  });
  const port = await server.start();
  console.log(`READY ${port}`);

  const stop = async () => {
    await server.stop();
    await manager.db?.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
