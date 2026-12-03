import { execFile } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

/**
 * Places that remember when the free trial began on this computer. The trial
 * start is the earliest one any of them holds, and every store is rewritten
 * with it, so deleting the app's data folder, reinstalling, or clearing one
 * store does not restart the trial. None of this touches company files, and
 * a missing store only ever means the trial may be shorter, never that the
 * books become unreadable.
 */
export interface TrialStore {
  name: string;
  read(): Promise<string | undefined>;
  write(startedAt: string): Promise<void>;
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: 5000, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout)))
    );
  });
}

/** A stable, hashed id for this computer; the raw id never leaves it. */
export async function getMachineId(): Promise<string | undefined> {
  let raw: string | undefined;
  try {
    if (process.platform === 'darwin') {
      const out = await run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
      raw = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out)?.[1];
    } else if (process.platform === 'win32') {
      const out = await run('reg', [
        'query',
        'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
        '/v',
        'MachineGuid',
      ]);
      raw = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(out)?.[1];
    } else {
      for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        raw = (await fs.readFile(file, 'utf8').catch(() => '')).trim();
        if (raw) {
          break;
        }
      }
    }
  } catch {
    raw = undefined;
  }
  if (!raw) {
    return undefined;
  }
  return createHash('sha256')
    .update(`ledra-machine:${raw}`)
    .digest('base64url')
    .slice(0, 32);
}

export function fileStore(name: string, file: string): TrialStore {
  return {
    name,
    async read() {
      const text = await fs.readFile(file, 'utf8').catch(() => '');
      return text.trim() || undefined;
    },
    async write(startedAt) {
      await fs.ensureDir(path.dirname(file));
      await fs.writeFile(file, startedAt);
    },
  };
}

const SERVICE = 'Ledra trial';

/** macOS login keychain, via the built-in `security` tool. */
export function keychainStore(account: string): TrialStore {
  return {
    name: 'keychain',
    async read() {
      const out = await run('security', [
        'find-generic-password',
        '-s',
        SERVICE,
        '-a',
        account,
        '-w',
      ]).catch(() => '');
      return out.trim() || undefined;
    },
    async write(startedAt) {
      await run('security', [
        'add-generic-password',
        '-U',
        '-s',
        SERVICE,
        '-a',
        account,
        '-w',
        startedAt,
      ]);
    },
  };
}

const REG_KEY = 'HKCU\\Software\\Ledra\\Trial';

/** Windows per-user registry, which survives uninstalling the app. */
export function registryStore(): TrialStore {
  return {
    name: 'registry',
    async read() {
      const out = await run('reg', ['query', REG_KEY, '/v', 'Started']).catch(
        () => ''
      );
      return /Started\s+REG_SZ\s+(\S+)/.exec(out)?.[1];
    },
    async write(startedAt) {
      await run('reg', [
        'add',
        REG_KEY,
        '/v',
        'Started',
        '/t',
        'REG_SZ',
        '/d',
        startedAt,
        '/f',
      ]);
    },
  };
}

/** The stores for this platform, besides the app's own licence.json. */
export function systemTrialStores(machineId: string | undefined): TrialStore[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      keychainStore(machineId ?? 'default'),
      fileStore(
        'preferences',
        path.join(home, 'Library', 'Preferences', '.ledra-trial')
      ),
    ];
  }
  if (process.platform === 'win32') {
    const local =
      process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [
      registryStore(),
      fileStore('local-appdata', path.join(local, '.ledra', 'trial')),
    ];
  }
  return [
    fileStore(
      'local-share',
      path.join(home, '.local', 'share', '.ledra-trial')
    ),
    fileStore('home', path.join(home, '.ledra-trial')),
  ];
}
