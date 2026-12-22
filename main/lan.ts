/**
 * LAN sharing in the main process: hosting the open company for other
 * computers, and working on a company hosted by another computer. Sharing
 * codes are kept in their own settings file, encrypted with the system
 * keychain where Electron offers it, never in the settings the window reads.
 */
import { randomUUID } from 'crypto';
import { app, safeStorage } from 'electron';
import Store from 'electron-store';
import { hostname, networkInterfaces } from 'os';
import config from 'utils/config';
import type { BackendResponse } from 'utils/ipc/types';
import { IPC_CHANNELS } from 'utils/messages';
import type { ChangeBatch, DbChange } from '../backend/database/changeFeed';
import databaseManager from '../backend/database/manager';
import { LOCAL_CLIENT } from '../backend/database/requestContext';
import { emitMainProcessError } from '../backend/helpers';
import { LanClient } from '../backend/lan/client';
import {
  isLanPath,
  isValidSharingCode,
  LanKind,
  LAN_DEFAULT_PORT,
  LAN_PATH_PREFIX,
  newSharingCode,
} from '../backend/lan/protocol';
import { LanClientInfo, LanServer } from '../backend/lan/server';
import type { Main } from '../main';

interface SavedConnection {
  id: string;
  host: string;
  port: number;
  code: string;
  companyName: string;
  /** This computer's id on that host */
  client: string;
  lastOpened: string;
}

interface HostSetting {
  dbPath: string;
  port: number;
  code: string;
}

interface LanStore {
  connections: SavedConnection[];
  hosts: HostSetting[];
}

export interface LanStatus {
  /** This computer is sharing the open company */
  sharing: null | {
    port: number;
    code: string;
    addresses: string[];
    computers: LanClientInfo[];
  };
  /** Why the open company cannot be shared, if it cannot */
  cannotShare: string | null;
  /** The open company is on another computer */
  remote: null | { host: string; port: number; companyName: string };
}

const store = new Store<LanStore>({
  name: 'lan',
  defaults: { connections: [], hosts: [] },
});

function protect(code: string) {
  return safeStorage.isEncryptionAvailable()
    ? `enc:${safeStorage.encryptString(code).toString('base64')}`
    : code;
}

function reveal(stored: string) {
  return stored.startsWith('enc:')
    ? safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'))
    : stored;
}

function getAddresses() {
  const addresses: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push(info.address);
      }
    }
  }
  return addresses;
}

export class LanManager {
  #main: Main;
  #server?: LanServer;
  #serverDbPath?: string;
  #remote?: { client: LanClient; connection: SavedConnection };
  #pending: ChangeBatch['changes'] = [];
  #flushTimer?: NodeJS.Timeout;

  constructor(main: Main) {
    this.#main = main;
    // Tell this window about writes made from other computers.
    databaseManager.changes.onChange((change) => {
      if (change.client !== LOCAL_CLIENT) {
        this.#queue(change);
      }
    });
  }

  get isRemote() {
    return !!this.#remote;
  }

  #queue(change: DbChange) {
    const { seq, schemaName, name } = change;
    this.#pending.push({ seq, schemaName, name });
    this.#flushTimer ??= setTimeout(() => {
      this.#flushTimer = undefined;
      const changes = this.#pending;
      this.#pending = [];
      this.#send({ changes, reload: false });
    }, 200);
  }

  #send(batch: Pick<ChangeBatch, 'changes' | 'reload'>) {
    this.#main.mainWindow?.webContents.send(IPC_CHANNELS.LAN_CHANGES, batch);
  }

  async status(): Promise<LanStatus> {
    const remote = this.#remote;
    return {
      sharing:
        this.#server?.isRunning &&
        this.#serverDbPath === databaseManager.db?.dbPath
          ? {
              port: this.#server.port,
              code: this.#hostSetting(this.#serverDbPath)?.code ?? '',
              addresses: getAddresses(),
              computers: this.#server.clients,
            }
          : null,
      cannotShare: remote ? null : await this.#cannotShare(),
      remote: remote
        ? {
            host: remote.connection.host,
            port: remote.connection.port,
            companyName: remote.connection.companyName,
          }
        : null,
    };
  }

  async #cannotShare(): Promise<string | null> {
    const dbPath = databaseManager.db?.dbPath;
    if (!dbPath || dbPath === ':memory:') {
      return 'Open a company first.';
    }
    if (!databaseManager.hasUsers) {
      return 'Add users in Settings first, so everyone signs in with their own name.';
    }
    const { user } = (await databaseManager.callAuth('status')) as {
      user: { role: string } | null;
    };
    if (user?.role !== 'Admin') {
      return 'Only an Admin can share this company.';
    }
    return null;
  }

  #hostSetting(dbPath?: string) {
    if (!dbPath) {
      return undefined;
    }
    const setting = store.get('hosts').find((host) => host.dbPath === dbPath);
    return setting && { ...setting, code: reveal(setting.code) };
  }

  #saveHostSetting(setting: HostSetting | null, dbPath: string) {
    const hosts = store.get('hosts').filter((host) => host.dbPath !== dbPath);
    if (setting) {
      hosts.push({ ...setting, code: protect(setting.code) });
    }
    store.set('hosts', hosts);
  }

  async startSharing(port?: number) {
    const problem = await this.#cannotShare();
    if (problem) {
      throw new Error(problem);
    }
    const dbPath = databaseManager.db!.dbPath;
    const existing = this.#hostSetting(dbPath);
    const setting = {
      dbPath,
      port: port || existing?.port || LAN_DEFAULT_PORT,
      code: existing?.code ?? newSharingCode(),
    };
    await this.#startServer(setting);
    this.#saveHostSetting(setting, dbPath);
    return await this.status();
  }

  async stopSharing() {
    const dbPath = this.#serverDbPath ?? databaseManager.db?.dbPath;
    await this.#stopServer();
    if (dbPath) {
      this.#saveHostSetting(null, dbPath);
    }
    return await this.status();
  }

  /** A new code: every computer has to enter it again. */
  async newCode() {
    const problem = await this.#cannotShare();
    if (problem) {
      throw new Error(problem);
    }
    const dbPath = databaseManager.db!.dbPath;
    const setting = {
      dbPath,
      port: this.#hostSetting(dbPath)?.port ?? LAN_DEFAULT_PORT,
      code: newSharingCode(),
    };
    await this.#startServer(setting);
    this.#saveHostSetting(setting, dbPath);
    return await this.status();
  }

  async #startServer(setting: HostSetting) {
    await this.#stopServer();
    const server = new LanServer({
      manager: databaseManager,
      sharingCode: setting.code,
      port: setting.port,
      appVersion: app.getVersion(),
    });
    try {
      await server.start();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new Error(
        code === 'EADDRINUSE'
          ? `Port ${setting.port} is in use by another program. Choose another port.`
          : (error as Error).message
      );
    }
    this.#server = server;
    this.#serverDbPath = setting.dbPath;
  }

  async #stopServer() {
    const server = this.#server;
    this.#server = undefined;
    this.#serverDbPath = undefined;
    await server?.stop();
  }

  /** A company opened here: share it again if it was shared before. */
  async onLocalCompanyOpened() {
    const dbPath = databaseManager.db?.dbPath;
    if (this.#serverDbPath && this.#serverDbPath !== dbPath) {
      await this.#stopServer();
    }
    const setting = this.#hostSetting(dbPath);
    if (!setting || this.#server) {
      return;
    }
    // Users may not be signed in yet; the server refuses requests until
    // the company has users, which it does if it was shared before.
    await this.#startServer(setting).catch(emitMainProcessError);
  }

  async onLocalCompanyClosing() {
    await this.#stopServer();
  }

  async addConnection(host: string, port: number, code: string) {
    host = host.trim();
    if (!host || /[\s/]/.test(host)) {
      throw new Error('Enter the host computer’s address, like 192.168.1.20.');
    }
    if (!isValidSharingCode(code)) {
      throw new Error('The sharing code has 20 letters and digits.');
    }
    port = port || LAN_DEFAULT_PORT;
    const connection: SavedConnection = {
      id: randomUUID(),
      host,
      port,
      code,
      companyName: '',
      client: randomUUID(),
      lastOpened: new Date().toISOString(),
    };
    const client = this.#client(connection);
    const hello = await client.hello();
    connection.companyName = hello.companyName || host;

    // One saved connection per host and company.
    const saved = store
      .get('connections')
      .filter((item) => !(item.host === host && item.port === port));
    saved.push({ ...connection, code: protect(code) });
    store.set('connections', saved);

    const dbPath = `${LAN_PATH_PREFIX}${connection.id}`;
    const savedPaths = new Set(
      saved.map((item) => `${LAN_PATH_PREFIX}${item.id}`)
    );
    const files = config
      .get('files', [])
      .filter((file) => !isLanPath(file.dbPath) || savedPaths.has(file.dbPath));
    files.unshift({
      id: connection.id,
      companyName: connection.companyName,
      dbPath,
      openCount: 0,
    });
    config.set('files', files);
    return { dbPath, companyName: connection.companyName };
  }

  removeConnection(dbPath: string) {
    const id = dbPath.slice(LAN_PATH_PREFIX.length);
    store.set(
      'connections',
      store.get('connections').filter((item) => item.id !== id)
    );
    config.set(
      'files',
      config.get('files', []).filter((file) => file.dbPath !== dbPath)
    );
  }

  hasConnection(dbPath: string) {
    return !!this.#connection(dbPath);
  }

  lastOpened(dbPath: string) {
    return this.#connection(dbPath)?.lastOpened ?? new Date(0).toISOString();
  }

  #connection(dbPath: string): SavedConnection | undefined {
    const id = dbPath.slice(LAN_PATH_PREFIX.length);
    const saved = store.get('connections').find((item) => item.id === id);
    return saved && { ...saved, code: reveal(saved.code) };
  }

  #client(connection: SavedConnection) {
    return new LanClient({
      host: connection.host,
      port: connection.port,
      sharingCode: connection.code,
      client: connection.client,
      name: hostname(),
      // No licenceDenial: office computers work under the host computer's
      // licence (unlimited LAN users), so they need no key or seat of
      // their own. The host still refuses changes if its own licence lapses.
    });
  }

  /** Opens a company on another computer; returns its country code. */
  async connectRemote(dbPath: string) {
    const connection = this.#connection(dbPath);
    if (!connection) {
      throw new Error('This shared company is no longer saved. Add it again.');
    }
    await this.leaveRemote();
    // Only one company is open at a time.
    await this.onLocalCompanyClosing();
    await databaseManager.call('close');

    const client = this.#client(connection);
    const hello = await client.hello();
    this.#remote = { client, connection };
    store.set(
      'connections',
      store
        .get('connections')
        .map((item) =>
          item.id === connection.id
            ? { ...item, lastOpened: new Date().toISOString() }
            : item
        )
    );
    client.startPolling((batch) => {
      if (this.#remote?.client === client) {
        this.#send(batch);
      }
    });
    return hello.countryCode;
  }

  async leaveRemote() {
    const remote = this.#remote;
    this.#remote = undefined;
    await remote?.client.close();
  }

  /** Sends a database request to the host, answered like the local IPC. */
  async forward(
    kind: LanKind,
    method: string | undefined,
    args: unknown[]
  ): Promise<BackendResponse> {
    const remote = this.#remote;
    if (!remote) {
      return { error: { name: 'Error', message: 'Not connected.' } };
    }
    if (kind === 'call' && method === 'close') {
      await this.leaveRemote();
      return {};
    }
    try {
      return await remote.client.send(kind, method, args);
    } catch (error) {
      return {
        error: {
          name: 'LanConnectionError',
          message: (error as Error).message,
        },
      };
    }
  }

  async shutdown() {
    await Promise.all([this.leaveRemote(), this.#stopServer()]);
  }
}
