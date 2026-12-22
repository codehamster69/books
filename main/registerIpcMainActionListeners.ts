import {
  MessageBoxOptions,
  OpenDialogOptions,
  SaveDialogOptions,
  app,
  dialog,
  ipcMain,
  shell,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import { constants } from 'fs';
import fs from 'fs-extra';
import os from 'os';
import type { RequestInit } from 'node-fetch';
import path from 'path';
import {
  BusySelection,
  SelectFileOptions,
  SelectFileReturn,
} from 'utils/types';
import databaseManager from '../backend/database/manager';
import { emitMainProcessError } from '../backend/helpers';
import { DownloadedFile, isStatementFile } from '../importers/bank/downloads';
import { readBusyFiles } from '../importers/busy/readBusy';
import { runTallyImport } from '../importers/tally/runTallyImport';
import { Main } from '../main';
import { DatabaseMethod } from '../utils/db/types';
import { IPC_ACTIONS } from '../utils/messages';
import config from '../utils/config';
import { LEGACY_PRODUCT_NAME, PRODUCT_NAME } from '../utils/brand';
import { getUrlAndTokenString, sendError } from './contactMothership';
import { getLanguageMap } from './getLanguageMap';
import { getTemplates } from './getPrintTemplates';
import { printHtmlDocument } from './printHtmlDocument';
import {
  getConfigFilesWithModified,
  getErrorHandledReponse,
  isNetworkError,
  setAndGetCleanedConfigFiles,
} from './helpers';
import { saveHtmlAsPdf } from './saveHtmlAsPdf';
import { initScheduler } from './initSheduler';
import { LanManager } from './lan';
import { isLanPath } from '../backend/lan/protocol';
import { LicenceManager } from './licence';
import {
  EmailAttachment,
  EmailMessage,
  getSmtpSettings,
  saveSharePdf,
  saveSmtpSettings,
  sendEmail,
  SmtpSettings,
  testSmtp,
} from './email';
import {
  getIrpSettings,
  IrpAction,
  IrpSecrets,
  IrpSettings,
  removeIrpSettings,
  runIrpAction,
  saveIrpSettings,
} from './irpSettings';
import {
  LICENCE_PUBLIC_KEY,
  LICENCE_SERVER_URL,
  REVOKED_LICENCE_IDS,
} from '../utils/licence/keys';
import { getMachineId, systemTrialStores } from './trialStores';
import { lookupGstinOnline } from './gstinLookup';

async function fetchTrialToken(machineId: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${LICENCE_SERVER_URL}/trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: machineId }),
      signal: controller.signal,
    });
    return response.ok
      ? ((await response.json()) as { token?: string }).token
      : undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function checkInLicence(info: {
  keyHash: string;
  machineId: string;
  nonce: string;
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${LICENCE_SERVER_URL}/api/app/checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key_hash: info.keyHash,
        machine: info.machineId,
        nonce: info.nonce,
        name: os.hostname().slice(0, 80),
        version: app.getVersion(),
      }),
      signal: controller.signal,
    });
    return response.ok
      ? ((await response.json()) as { token?: string }).token
      : undefined;
  } finally {
    clearTimeout(timer);
  }
}

export default function registerIpcMainActionListeners(main: Main) {
  // Licensing is off in development and tests unless explicitly turned on.
  const enforceLicence =
    (!main.isDevelopment && !main.isTest) ||
    process.env.LEDRA_ENFORCE_LICENCE === '1';
  const licenceReady = (async () => {
    const machineId = enforceLicence ? await getMachineId() : undefined;
    const manager = new LicenceManager({
      folder: app.getPath('userData'),
      publicKey: enforceLicence ? LICENCE_PUBLIC_KEY : '',
      revokedIds: REVOKED_LICENCE_IDS,
      trialStores: enforceLicence ? systemTrialStores(machineId) : [],
      machineId,
      fetchTrialToken: LICENCE_SERVER_URL ? fetchTrialToken : undefined,
      checkIn: LICENCE_SERVER_URL ? checkInLicence : undefined,
    });
    await manager.load();
    // In the background: never delays opening the app.
    void manager.syncTrialOnline().catch(() => undefined);
    void manager.checkInOnline().catch(() => undefined);
    // Keep this computer's seat fresh while the app stays open for days.
    if (LICENCE_SERVER_URL) {
      setInterval(() => {
        void manager.checkInOnline().catch(() => undefined);
      }, 6 * 60 * 60 * 1000).unref();
    }
    return manager;
  })().catch((error) => {
    emitMainProcessError(error);
    return undefined;
  });
  let licence: LicenceManager | undefined;
  void licenceReady.then((manager) => (licence = manager));
  // No manager means it is still loading or failed: refuse rather than let
  // everything through.
  const licenceFailed = 'Licensing could not start; restart Ledra.';
  databaseManager.licenceWriteDenial = () =>
    licence
      ? licence.writeDenial()
      : enforceLicence && LICENCE_PUBLIC_KEY
      ? licenceFailed
      : null;

  ipcMain.handle(IPC_ACTIONS.GET_SMTP_SETTINGS, () => getSmtpSettings());
  ipcMain.handle(
    IPC_ACTIONS.SAVE_SMTP_SETTINGS,
    (_, settings: SmtpSettings, password?: string) =>
      saveSmtpSettings(settings, password)
  );
  ipcMain.handle(IPC_ACTIONS.TEST_SMTP, async () => await testSmtp());
  ipcMain.handle(IPC_ACTIONS.GET_IRP_SETTINGS, (_, gstin: string) =>
    getIrpSettings(gstin)
  );
  ipcMain.handle(
    IPC_ACTIONS.SAVE_IRP_SETTINGS,
    (_, settings: IrpSettings, secrets: IrpSecrets) =>
      saveIrpSettings(settings, secrets)
  );
  ipcMain.handle(IPC_ACTIONS.REMOVE_IRP_SETTINGS, (_, gstin: string) =>
    removeIrpSettings(gstin)
  );
  ipcMain.handle(
    IPC_ACTIONS.IRP_ACTION,
    async (_, gstin: string, request: IrpAction) =>
      await runIrpAction(gstin, request)
  );
  ipcMain.handle(
    IPC_ACTIONS.SEND_EMAIL,
    async (_, message: EmailMessage) => await sendEmail(message, app)
  );
  ipcMain.handle(
    IPC_ACTIONS.SAVE_SHARE_PDF,
    async (_, attachment: EmailAttachment) =>
      await saveSharePdf(attachment, app, PRODUCT_NAME)
  );

  const lan = new LanManager(main);
  app.on('before-quit', () => {
    void lan.shutdown();
  });
  const lanAction =
    <A extends unknown[]>(action: (...args: A) => Promise<unknown>) =>
    async (_: unknown, ...args: A) =>
      await getErrorHandledReponse(async () => await action(...args));
  ipcMain.handle(
    IPC_ACTIONS.LAN_STATUS,
    lanAction(() => lan.status())
  );
  ipcMain.handle(
    IPC_ACTIONS.LAN_START_SHARING,
    lanAction((port?: number) => lan.startSharing(port))
  );
  ipcMain.handle(
    IPC_ACTIONS.LAN_STOP_SHARING,
    lanAction(() => lan.stopSharing())
  );
  ipcMain.handle(
    IPC_ACTIONS.LAN_NEW_CODE,
    lanAction(() => lan.newCode())
  );
  ipcMain.handle(
    IPC_ACTIONS.LAN_ADD_CONNECTION,
    lanAction((host: string, port: number, code: string) =>
      lan.addConnection(host, port, code)
    )
  );
  ipcMain.handle(
    IPC_ACTIONS.LAN_REMOVE_CONNECTION,
    lanAction((dbPath: string) => Promise.resolve(lan.removeConnection(dbPath)))
  );

  const getLicence = async () => {
    const manager = await licenceReady;
    if (!manager) {
      throw new Error(licenceFailed);
    }
    return manager;
  };
  ipcMain.handle(IPC_ACTIONS.GET_LICENCE_STATUS, async () => {
    // Not thrown: the books still open, read-only.
    return (
      (await licenceReady)?.status() ?? {
        state: 'trialEnded',
        writable: false,
        keyError: licenceFailed,
      }
    );
  });
  ipcMain.handle(IPC_ACTIONS.ACTIVATE_LICENCE, async (_, key: string) => {
    // Returned, not thrown: Electron prefixes thrown messages with IPC noise.
    try {
      const manager = await getLicence();
      const status = await manager.activate(key);
      void manager.checkInOnline().catch(() => undefined);
      return { status };
    } catch (error) {
      return { error: (error as Error).message };
    }
  });
  ipcMain.handle(IPC_ACTIONS.LOOKUP_GSTIN, async (_, gstin: string) => {
    const identity = (await (await licenceReady)?.serviceIdentity()) ?? {};
    return lookupGstinOnline(LICENCE_SERVER_URL, gstin, {
      ...identity,
      machineId: identity.machineId ?? (await getMachineId()),
    });
  });
  ipcMain.handle(IPC_ACTIONS.REMOVE_LICENCE, async () => {
    return await (await getLicence()).remove();
  });

  databaseManager.canBackUpAutomatically = async (dbPath) => {
    const folder = path.resolve(path.dirname(dbPath));
    if (folder !== path.resolve(await getDefaultDatabaseFolder(main))) {
      return false;
    }

    const realFolder = await fs.realpath(folder);
    const realCompany = await fs.realpath(dbPath);
    if (realFolder !== folder || path.dirname(realCompany) !== realFolder) {
      return false;
    }

    const cloudRoots = [
      process.env.OneDrive,
      process.env.OneDriveConsumer,
      process.env.OneDriveCommercial,
      path.join(app.getPath('home'), 'Library', 'CloudStorage'),
      path.join(app.getPath('home'), 'Library', 'Mobile Documents'),
    ];
    if (cloudRoots.some((root) => root && isInside(folder, root))) {
      return false;
    }

    if (
      process.platform === 'darwin' &&
      isInside(folder, app.getPath('documents'))
    ) {
      const iCloudDocuments = path.join(
        app.getPath('home'),
        'Library',
        'Mobile Documents',
        'com~apple~CloudDocs',
        'Documents'
      );
      if (await fs.pathExists(iCloudDocuments)) {
        return false;
      }
    }
    return true;
  };

  ipcMain.handle(IPC_ACTIONS.LIST_BACKUPS, () => databaseManager.listBackups());
  ipcMain.handle(IPC_ACTIONS.BACK_UP_NOW, () => databaseManager.backUpNow());
  ipcMain.handle(
    IPC_ACTIONS.RESTORE_BACKUP,
    async ({ sender }, name: string) => {
      await databaseManager.restoreBackup(name);
      setImmediate(() => {
        if (!sender.isDestroyed()) {
          sender.reload();
        }
      });
    }
  );
  ipcMain.handle(IPC_ACTIONS.OPEN_BACKUP_FOLDER, async () => {
    const error = await shell.openPath(
      path.resolve(await databaseManager.openBackupFolder())
    );
    if (error) {
      throw new Error(error);
    }
  });

  ipcMain.handle(IPC_ACTIONS.CHECK_DB_ACCESS, async (_, filePath: string) => {
    if (isLanPath(filePath)) {
      return lan.hasConnection(filePath);
    }
    try {
      await fs.access(filePath, constants.W_OK | constants.R_OK);
    } catch {
      return false;
    }

    return true;
  });

  ipcMain.handle(IPC_ACTIONS.GET_DB_DEFAULT_PATH, async (_, name: string) => {
    // "A/B Traders" must not become a folder, nor "../x" leave this one.
    const companyName = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
    const dbsPath = await getDefaultDatabaseFolder(main);

    const backupPath = path.join(dbsPath, 'backups');
    await fs.ensureDir(backupPath);

    let dbFilePath = path.join(dbsPath, `${companyName}.books.db`);

    if (await fs.pathExists(dbFilePath)) {
      const option = await dialog.showMessageBox({
        type: 'question',
        title: 'File Exists',
        message: `Filename already exists. Do you want to overwrite the existing file or create a new one?`,
        buttons: ['Overwrite', 'New'],
      });

      if (option.response === 1) {
        const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '');

        dbFilePath = path.join(dbsPath, `${companyName}_${timestamp}.books.db`);

        await dialog.showMessageBox({
          type: 'info',
          message: `New file: ${path.basename(dbFilePath)}`,
        });
      }
    }

    return dbFilePath;
  });

  ipcMain.handle(
    IPC_ACTIONS.GET_OPEN_FILEPATH,
    async (_, options: OpenDialogOptions) => {
      return await dialog.showOpenDialog(main.mainWindow!, options);
    }
  );

  // Files are written only where the person chose to save something.
  const chosenPaths = new Set<string>();
  const assertChosen = (savePath: string) => {
    const resolved = path.resolve(savePath);
    // getSavePath in src/utils/ui.ts adds a missing extension.
    const chosen = [...chosenPaths].some(
      (filePath) =>
        resolved === filePath ||
        (resolved.startsWith(filePath + '.') &&
          /^(\.\w+)+$/.test(resolved.slice(filePath.length)))
    );
    if (!chosen) {
      throw new Error('Choose where to save this file first.');
    }
  };

  ipcMain.handle(
    IPC_ACTIONS.GET_SAVE_FILEPATH,
    async (_, options: SaveDialogOptions) => {
      const result = await dialog.showSaveDialog(main.mainWindow!, options);
      if (!result.canceled && result.filePath) {
        chosenPaths.add(path.resolve(result.filePath));
      }
      return result;
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.GET_DIALOG_RESPONSE,
    async (_, options: MessageBoxOptions) => {
      if (main.isDevelopment || main.isLinux) {
        Object.assign(options, { icon: main.icon });
      }

      return await dialog.showMessageBox(main.mainWindow!, options);
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.SHOW_ERROR,
    (_, { title, content }: { title: string; content: string }) => {
      return dialog.showErrorBox(title, content);
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.SAVE_HTML_AS_PDF,
    async (
      _,
      html: string,
      savePath: string,
      width: number,
      height: number
    ) => {
      assertChosen(savePath);
      return await saveHtmlAsPdf(html, savePath, app, width, height);
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.PRINT_HTML_DOCUMENT,
    async (_, html: string, width: number, height: number) => {
      return await printHtmlDocument(html, app, width, height);
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.SAVE_DATA,
    async (_, data: string | Uint8Array, savePath: string) => {
      assertChosen(savePath);
      if (typeof data === 'string') {
        return await fs.writeFile(savePath, data, { encoding: 'utf-8' });
      }

      return await fs.writeFile(savePath, data);
    }
  );

  ipcMain.handle(IPC_ACTIONS.SEND_ERROR, async (_, bodyJson: string) => {
    await sendError(bodyJson, main);
  });

  ipcMain.handle(IPC_ACTIONS.CHECK_FOR_UPDATES, async () => {
    if (main.isDevelopment || main.checkedForUpdate) {
      return;
    }

    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      if (isNetworkError(error as Error)) {
        return;
      }

      emitMainProcessError(error);
    }
    main.checkedForUpdate = true;
  });

  ipcMain.handle(IPC_ACTIONS.GET_LANGUAGE_MAP, async (_, code: string) => {
    const obj = { languageMap: {}, success: true, message: '' };
    try {
      obj.languageMap = await getLanguageMap(code);
    } catch (err) {
      obj.success = false;
      obj.message = (err as Error).message;
    }

    return obj;
  });

  ipcMain.handle(
    IPC_ACTIONS.LIST_DOWNLOADS,
    async (): Promise<DownloadedFile[]> => {
      const folder = app.getPath('downloads');
      const files: DownloadedFile[] = [];
      let names: string[] = [];
      try {
        names = await fs.readdir(folder);
      } catch {
        return files;
      }
      for (const name of names) {
        const filePath = path.join(folder, name);
        try {
          const stat = await fs.stat(filePath);
          const file = {
            path: filePath,
            name,
            size: stat.size,
            modified: stat.mtimeMs,
          };
          if (stat.isFile() && isStatementFile(file)) {
            files.push(file);
          }
        } catch {
          continue;
        }
      }
      return files.sort((a, b) => b.modified - a.modified);
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.READ_DOWNLOAD,
    async (_, filePath: string): Promise<Buffer | null> => {
      // Only plain files directly inside Downloads, so the renderer can't
      // read anything else through this.
      const folder = path.resolve(app.getPath('downloads'));
      const resolved = path.resolve(filePath);
      if (path.dirname(resolved) !== folder) {
        return null;
      }
      const stat = await fs.stat(resolved);
      const file = {
        path: resolved,
        name: path.basename(resolved),
        size: stat.size,
        modified: stat.mtimeMs,
      };
      if (!stat.isFile() || !isStatementFile(file)) {
        return null;
      }
      return await fs.readFile(resolved);
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.SELECT_BUSY_DATA,
    async (): Promise<BusySelection> => {
      const { filePaths, canceled } = await dialog.showOpenDialog(
        main.mainWindow!,
        {
          title: 'Select Busy company files',
          filters: [{ name: 'Busy data', extensions: ['bds', 'zip'] }],
          properties: ['openFile', 'multiSelections'],
        }
      );
      if (canceled || !filePaths.length) {
        return { canceled: true, names: [] };
      }
      try {
        return {
          canceled: false,
          names: filePaths.map((filePath) => path.basename(filePath)),
          data: await readBusyFiles(filePaths),
        };
      } catch (error) {
        return {
          canceled: false,
          names: filePaths.map((filePath) => path.basename(filePath)),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.SELECT_FILE,
    async (_, options: SelectFileOptions): Promise<SelectFileReturn> => {
      const response: SelectFileReturn = {
        name: '',
        filePath: '',
        success: false,
        data: Buffer.from('', 'utf-8'),
        canceled: false,
      };
      const { filePaths, canceled } = await dialog.showOpenDialog(
        main.mainWindow!,
        { ...options, properties: ['openFile'] }
      );

      response.filePath = filePaths?.[0];
      response.canceled = canceled;

      if (!response.filePath) {
        return response;
      }

      response.success = true;
      if (canceled) {
        return response;
      }

      response.name = path.basename(response.filePath);
      response.data = await fs.readFile(response.filePath);
      return response;
    }
  );

  ipcMain.handle(IPC_ACTIONS.GET_CREDS, () => {
    return getUrlAndTokenString();
  });

  ipcMain.handle(IPC_ACTIONS.DELETE_FILE, async (_, filePath: string) => {
    return getErrorHandledReponse(async () => {
      const files = config.get('files', []);
      if (!files.some(({ dbPath }) => dbPath === filePath)) {
        throw new Error('Only companies in the list can be deleted.');
      }
      await fs.unlink(filePath);
    });
  });

  ipcMain.handle(IPC_ACTIONS.GET_DB_LIST, async () => {
    const files = await setAndGetCleanedConfigFiles(lan);
    return await getConfigFilesWithModified(files, lan);
  });

  ipcMain.handle(IPC_ACTIONS.GET_ENV, async () => {
    let version = app.getVersion();
    if (main.isDevelopment) {
      const packageJson = await fs.readFile('package.json', 'utf-8');
      version = (JSON.parse(packageJson) as { version: string }).version;
    }

    return {
      isDevelopment: main.isDevelopment,
      platform: process.platform,
      version,
    };
  });

  ipcMain.handle(
    IPC_ACTIONS.GET_TEMPLATES,
    async (_, posPrintWidth?: number) => {
      return getTemplates(posPrintWidth);
    }
  );

  ipcMain.handle(IPC_ACTIONS.INIT_SHEDULER, async () => {
    return initScheduler();
  });

  /**
   * Database Related Actions
   */

  ipcMain.handle(
    IPC_ACTIONS.DB_CREATE,
    async (_, dbPath: string, countryCode: string) => {
      return await getErrorHandledReponse(async () => {
        // An existing file here is replaced, so take only company files.
        if (dbPath !== ':memory:' && !dbPath.endsWith('.db')) {
          throw new Error('A company file name must end in .db');
        }
        await licenceReady;
        await lan.leaveRemote();
        await lan.onLocalCompanyClosing();
        const code = await databaseManager.createNewDatabase(
          dbPath,
          countryCode
        );
        await lan.onLocalCompanyOpened();
        return code;
      });
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.DB_CONNECT,
    async (_, dbPath: string, countryCode?: string) => {
      return await getErrorHandledReponse(async () => {
        if (isLanPath(dbPath)) {
          return await lan.connectRemote(dbPath);
        }
        await licenceReady;
        await lan.leaveRemote();
        const code = await databaseManager.connectToDatabase(
          dbPath,
          countryCode
        );
        await lan.onLocalCompanyOpened();
        return code;
      });
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.DB_CALL,
    async (_, method: DatabaseMethod, ...args: unknown[]) => {
      if (lan.isRemote) {
        return await lan.forward('call', method, args);
      }
      return await getErrorHandledReponse(async () => {
        if (method === 'close') {
          await lan.onLocalCompanyClosing();
        }
        return await databaseManager.call(method, ...args);
      });
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.DB_BESPOKE,
    async (_, method: string, ...args: unknown[]) => {
      if (lan.isRemote && method !== 'runTallyImport') {
        return await lan.forward('bespoke', method, args);
      }
      return await getErrorHandledReponse(async () => {
        if (method === 'runTallyImport') {
          if (lan.isRemote) {
            throw new Error(
              'Import from Tally on the computer that shares this company.'
            );
          }
          const [dbPath, masters, vouchers, options] = args as [
            string,
            Parameters<typeof runTallyImport>[1],
            Parameters<typeof runTallyImport>[2],
            Parameters<typeof runTallyImport>[3]
          ];
          if (!options.preview) {
            databaseManager.assertCanPost();
          }
          const db = databaseManager.db;
          if (!db || db.dbPath !== dbPath) {
            throw new Error('The selected company database has changed');
          }
          return await runTallyImport(db, masters, vouchers, options);
        }
        return await databaseManager.callBespoke(method, ...args);
      });
    }
  );

  ipcMain.handle(
    IPC_ACTIONS.DB_AUTH,
    async (_, method: string, ...args: unknown[]) => {
      if (lan.isRemote) {
        return await lan.forward('auth', method, args);
      }
      return await getErrorHandledReponse(async () => {
        return await databaseManager.callAuth(method, ...args);
      });
    }
  );

  ipcMain.handle(IPC_ACTIONS.DB_SCHEMA, async () => {
    if (lan.isRemote) {
      return await lan.forward('schema', undefined, []);
    }
    return await getErrorHandledReponse(() => {
      return databaseManager.getSchemaMap();
    });
  });
}

async function getDefaultDatabaseFolder(main: Main) {
  let root: string;
  try {
    root = app.getPath('documents');
  } catch {
    root = app.getPath('userData');
  }

  if (main.isDevelopment) {
    root = 'dbs';
  }

  const legacy = path.join(root, LEGACY_PRODUCT_NAME);
  return (await fs.pathExists(legacy)) ? legacy : path.join(root, PRODUCT_NAME);
}

function isInside(folder: string, root: string) {
  const relative = path.relative(root, folder);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative))
  );
}
