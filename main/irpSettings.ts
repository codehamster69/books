import { safeStorage } from 'electron';
import config from 'utils/config';
export type { IrpAction } from './irpApi';
import {
  createIrpClient,
  IrpAction,
  IrpClient,
  IrpConfig,
  IrpProvider,
  IrpResult,
} from './irpApi';

/**
 * The user's own e-invoice API access (GSP or direct), per GSTIN, kept in
 * this computer's app config. The password and client secret are encrypted
 * with the OS keychain (safeStorage) and never sent back to the renderer.
 */

export type IrpSettings = {
  provider: IrpProvider;
  sandbox: boolean;
  gstin: string;
  username: string;
  clientId: string;
  publicKey: string;
  baseUrl: string;
};

export type IrpSettingsView = IrpSettings & {
  hasPassword: boolean;
  hasClientSecret: boolean;
};

export type IrpSecrets = { password?: string; clientSecret?: string };

type Stored = IrpSettings & {
  password?: string;
  clientSecret?: string;
  encrypted?: boolean;
};

const KEY = 'irpApi';

type Store = Record<string, Stored>;
const store = config as unknown as {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
};

const readAll = () => (store.get(KEY) as Store | undefined) ?? {};
const normalize = (gstin: string) => gstin.trim().toUpperCase();

const clients = new Map<string, IrpClient>();

export function getIrpSettings(gstin: string): IrpSettingsView | null {
  const stored = readAll()[normalize(gstin)];
  if (!stored) {
    return null;
  }
  const { password, clientSecret, encrypted, ...settings } = stored;
  void encrypted;
  return {
    ...settings,
    hasPassword: !!password,
    hasClientSecret: !!clientSecret,
  };
}

function seal(value: string, encrypt: boolean) {
  return encrypt ? safeStorage.encryptString(value).toString('base64') : value;
}

function open(value: string | undefined, encrypted?: boolean) {
  if (!value) return '';
  return encrypted
    ? safeStorage.decryptString(Buffer.from(value, 'base64'))
    : value;
}

/**
 * Saves settings; empty secrets keep the ones already saved, unless the
 * server changed: saved secrets go only to the server they were typed for.
 */
export function saveIrpSettings(settings: IrpSettings, secrets: IrpSecrets) {
  const gstin = normalize(settings.gstin);
  const all = readAll();
  const saved = all[gstin];
  const provider = settings.provider === 'nic' ? 'nic' : 'adaequare';
  const old =
    saved?.provider === provider && saved.baseUrl === settings.baseUrl.trim()
      ? saved
      : undefined;
  const encrypt = safeStorage.isEncryptionAvailable();
  // Re-seal old secrets if encryption availability changed.
  const password =
    secrets.password || open(old?.password, old?.encrypted) || undefined;
  const clientSecret =
    secrets.clientSecret ||
    open(old?.clientSecret, old?.encrypted) ||
    undefined;

  all[gstin] = {
    provider,
    sandbox: !!settings.sandbox,
    gstin,
    username: settings.username.trim(),
    clientId: settings.clientId.trim(),
    publicKey: settings.publicKey.trim(),
    baseUrl: settings.baseUrl.trim(),
    password: password ? seal(password, encrypt) : undefined,
    clientSecret: clientSecret ? seal(clientSecret, encrypt) : undefined,
    encrypted: encrypt,
  };
  store.set(KEY, all);
  clients.delete(gstin);
}

export function removeIrpSettings(gstin: string) {
  const all = readAll();
  delete all[normalize(gstin)];
  store.set(KEY, all);
  clients.delete(normalize(gstin));
}

function getClient(gstin: string): IrpClient {
  const key = normalize(gstin);
  const cached = clients.get(key);
  if (cached) {
    return cached;
  }
  const stored = readAll()[key];
  if (!stored?.username || !stored.password || !stored.clientId) {
    throw new Error(
      'E-invoice API is not set up for this GSTIN. Add it in Settings > E-invoice API.'
    );
  }
  const irpConfig: IrpConfig = {
    ...stored,
    password: open(stored.password, stored.encrypted),
    clientSecret: open(stored.clientSecret, stored.encrypted),
  };
  const client = createIrpClient(irpConfig);
  clients.set(key, client);
  return client;
}

export async function runIrpAction(
  gstin: string,
  request: IrpAction
): Promise<IrpResult<unknown>> {
  try {
    const client = getClient(gstin);
    switch (request.action) {
      case 'test':
        await client.authenticate();
        return { ok: true, data: null };
      case 'generateIrn':
        return await client.generateIrn(request.invoice);
      case 'getIrn':
        return await client.getIrn(request.irn);
      case 'cancelIrn':
        return await client.cancelIrn(
          request.irn,
          request.reason,
          request.remark
        );
      case 'generateEwb':
        return await client.generateEwb(request.details);
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  return { ok: false, error: 'Unknown action' };
}
