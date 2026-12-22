import type { GstinLookupResult } from '../regional/in/gstin';
import type {
  OpenDialogOptions,
  OpenDialogReturnValue,
  SaveDialogOptions,
  SaveDialogReturnValue,
} from 'electron';
import type { DownloadedFile } from '../importers/bank/downloads';
import { contextBridge, ipcRenderer } from 'electron';
import type { ConfigMap } from 'fyo/core/types';
import config from 'utils/config';
import type { DatabaseMethod } from 'utils/db/types';
import type { BackendResponse, UpdateCheck } from 'utils/ipc/types';
import type { LicenceStatus } from 'utils/licence';
import type {
  EmailAttachment,
  EmailMessage,
  SendResult,
  SmtpSettings,
  SmtpSettingsView,
} from './email';
import type { IrpResult } from './irpApi';
import type {
  IrpAction,
  IrpSecrets,
  IrpSettings,
  IrpSettingsView,
} from './irpSettings';
import { IPC_ACTIONS, IPC_CHANNELS, IPC_MESSAGES } from 'utils/messages';
import type {
  BusySelection,
  ConfigFilesWithModified,
  Creds,
  LanguageMap,
  SelectFileOptions,
  SelectFileReturn,
  TemplateFile,
} from 'utils/types';

const ipc = {
  desktop: true,

  listBackups(): Promise<{ name: string; date: string; size: number }[]> {
    return ipcRenderer.invoke(IPC_ACTIONS.LIST_BACKUPS) as Promise<
      { name: string; date: string; size: number }[]
    >;
  },

  async backUpNow(): Promise<void> {
    await ipcRenderer.invoke(IPC_ACTIONS.BACK_UP_NOW);
  },

  async restoreBackup(name: string): Promise<void> {
    await ipcRenderer.invoke(IPC_ACTIONS.RESTORE_BACKUP, name);
  },

  async openBackupFolder(): Promise<void> {
    await ipcRenderer.invoke(IPC_ACTIONS.OPEN_BACKUP_FOLDER);
  },

  /** Methods: OffsiteActions in main/offsite.ts */
  async offsite(method: string, ...args: unknown[]) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.OFFSITE,
      method,
      ...args
    )) as BackendResponse;
  },

  reloadWindow() {
    return ipcRenderer.send(IPC_MESSAGES.RELOAD_MAIN_WINDOW);
  },

  minimizeWindow() {
    return ipcRenderer.send(IPC_MESSAGES.MINIMIZE_MAIN_WINDOW);
  },

  toggleMaximize() {
    return ipcRenderer.send(IPC_MESSAGES.MAXIMIZE_MAIN_WINDOW);
  },

  isMaximized() {
    return new Promise((resolve) => {
      ipcRenderer.send(IPC_MESSAGES.ISMAXIMIZED_MAIN_WINDOW);
      ipcRenderer.once(
        IPC_MESSAGES.ISMAXIMIZED_RESULT,
        (_event, isMaximized) => {
          resolve(isMaximized);
        }
      );
    });
  },

  isFullscreen() {
    return new Promise((resolve) => {
      ipcRenderer.send(IPC_MESSAGES.ISFULLSCREEN_MAIN_WINDOW);
      ipcRenderer.once(
        IPC_MESSAGES.ISFULLSCREEN_RESULT,
        (_event, isFullscreen) => {
          resolve(isFullscreen);
        }
      );
    });
  },

  closeWindow() {
    return ipcRenderer.send(IPC_MESSAGES.CLOSE_MAIN_WINDOW);
  },

  async getCreds() {
    return (await ipcRenderer.invoke(IPC_ACTIONS.GET_CREDS)) as Creds;
  },

  async getLanguageMap(code: string) {
    return (await ipcRenderer.invoke(IPC_ACTIONS.GET_LANGUAGE_MAP, code)) as {
      languageMap: LanguageMap;
      success: boolean;
      message: string;
    };
  },

  async getTemplates(posTemplateWidth?: number): Promise<TemplateFile[]> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_TEMPLATES,
      posTemplateWidth
    )) as TemplateFile[];
  },

  async initScheduler() {
    await ipcRenderer.invoke(IPC_ACTIONS.INIT_SHEDULER);
  },

  async selectFile(options: SelectFileOptions): Promise<SelectFileReturn> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.SELECT_FILE,
      options
    )) as SelectFileReturn;
  },

  /** Asks for Busy company files and returns the tables the import needs. */
  async selectBusyData(): Promise<BusySelection> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.SELECT_BUSY_DATA
    )) as BusySelection;
  },

  /** Recent bank statement files in the user's Downloads folder. */
  async listDownloads(): Promise<DownloadedFile[]> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.LIST_DOWNLOADS
    )) as DownloadedFile[];
  },

  /** Reads a file listed by listDownloads; other paths are refused. */
  async readDownload(filePath: string): Promise<Buffer | null> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.READ_DOWNLOAD,
      filePath
    )) as Buffer | null;
  },

  async getSaveFilePath(options: SaveDialogOptions) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_SAVE_FILEPATH,
      options
    )) as SaveDialogReturnValue;
  },

  async getOpenFilePath(options: OpenDialogOptions) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_OPEN_FILEPATH,
      options
    )) as OpenDialogReturnValue;
  },

  async checkDbAccess(filePath: string) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.CHECK_DB_ACCESS,
      filePath
    )) as boolean;
  },

  /** `manual`: the user asked, so there is always an answer to show. */
  async checkForUpdates(manual = false) {
    return (await ipcRenderer.invoke(IPC_ACTIONS.CHECK_FOR_UPDATES, manual)) as
      | UpdateCheck
      | undefined;
  },

  openLink(link: string) {
    ipcRenderer.send(IPC_MESSAGES.OPEN_EXTERNAL, link);
  },

  async deleteFile(filePath: string) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.DELETE_FILE,
      filePath
    )) as BackendResponse;
  },

  async saveData(data: string | Uint8Array, savePath: string) {
    await ipcRenderer.invoke(IPC_ACTIONS.SAVE_DATA, data, savePath);
  },

  showItemInFolder(filePath: string) {
    ipcRenderer.send(IPC_MESSAGES.SHOW_ITEM_IN_FOLDER, filePath);
  },

  async makePDF(
    html: string,
    savePath: string,
    width: number,
    height: number
  ): Promise<boolean> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.SAVE_HTML_AS_PDF,
      html,
      savePath,
      width,
      height
    )) as boolean;
  },

  async printDocument(
    html: string,
    width: number,
    height: number
  ): Promise<boolean> {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.PRINT_HTML_DOCUMENT,
      html,
      width,
      height
    )) as boolean;
  },

  async getDbList() {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_DB_LIST
    )) as ConfigFilesWithModified[];
  },

  async getDbDefaultPath(companyName: string) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_DB_DEFAULT_PATH,
      companyName
    )) as string;
  },

  async getSmtpSettings() {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_SMTP_SETTINGS
    )) as SmtpSettingsView | null;
  },

  async saveSmtpSettings(settings: SmtpSettings, password?: string) {
    await ipcRenderer.invoke(
      IPC_ACTIONS.SAVE_SMTP_SETTINGS,
      settings,
      password
    );
  },

  async testSmtp() {
    return (await ipcRenderer.invoke(IPC_ACTIONS.TEST_SMTP)) as SendResult;
  },

  async sendEmail(message: EmailMessage) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.SEND_EMAIL,
      message
    )) as SendResult;
  },

  async getIrpSettings(gstin: string) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_IRP_SETTINGS,
      gstin
    )) as IrpSettingsView | null;
  },

  async saveIrpSettings(settings: IrpSettings, secrets: IrpSecrets) {
    await ipcRenderer.invoke(IPC_ACTIONS.SAVE_IRP_SETTINGS, settings, secrets);
  },

  async removeIrpSettings(gstin: string) {
    await ipcRenderer.invoke(IPC_ACTIONS.REMOVE_IRP_SETTINGS, gstin);
  },

  async irpAction(gstin: string, request: IrpAction) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.IRP_ACTION,
      gstin,
      request
    )) as IrpResult<unknown>;
  },

  async saveSharePdf(attachment: EmailAttachment) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.SAVE_SHARE_PDF,
      attachment
    )) as string;
  },

  async getLicenceStatus() {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.GET_LICENCE_STATUS
    )) as LicenceStatus;
  },

  async activateLicence(key: string) {
    return (await ipcRenderer.invoke(IPC_ACTIONS.ACTIVATE_LICENCE, key)) as
      | { status: LicenceStatus; error?: undefined }
      | { error: string; status?: undefined };
  },

  async lookupGstin(gstin: string) {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.LOOKUP_GSTIN,
      gstin
    )) as GstinLookupResult;
  },

  async removeLicence() {
    return (await ipcRenderer.invoke(
      IPC_ACTIONS.REMOVE_LICENCE
    )) as LicenceStatus;
  },

  async getEnv() {
    return (await ipcRenderer.invoke(IPC_ACTIONS.GET_ENV)) as {
      isDevelopment: boolean;
      platform: string;
      version: string;
    };
  },

  openExternalUrl(url: string) {
    ipcRenderer.send(IPC_MESSAGES.OPEN_EXTERNAL, url);
  },

  async showError(title: string, content: string) {
    await ipcRenderer.invoke(IPC_ACTIONS.SHOW_ERROR, { title, content });
  },

  async sendError(body: string) {
    await ipcRenderer.invoke(IPC_ACTIONS.SEND_ERROR, body);
  },

  registerMainProcessErrorListener(
    listener: (error: unknown, more?: Record<string, unknown>) => void
  ) {
    ipcRenderer.on(
      IPC_CHANNELS.LOG_MAIN_PROCESS_ERROR,
      (_event, error: unknown, more?: Record<string, unknown>) =>
        listener(error, more)
    );
  },

  registerConsoleLogListener(listener: (...args: unknown[]) => void) {
    ipcRenderer.on(IPC_CHANNELS.CONSOLE_LOG, (_event, ...args: unknown[]) =>
      listener(...args)
    );
  },

  registerShowAboutListener(listener: (check: boolean) => void) {
    ipcRenderer.on(IPC_CHANNELS.SHOW_ABOUT, (_event, check: boolean) =>
      listener(check)
    );
  },

  registerLanChangesListener(
    listener: (batch: {
      changes: { schemaName: string; name: string }[];
      reload: boolean;
    }) => void
  ) {
    ipcRenderer.on(IPC_CHANNELS.LAN_CHANGES, (_event, batch) =>
      listener(batch as Parameters<typeof listener>[0])
    );
  },

  lan: {
    async status() {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.LAN_STATUS
      )) as BackendResponse;
    },

    async startSharing(port?: number) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.LAN_START_SHARING,
        port
      )) as BackendResponse;
    },

    async stopSharing() {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.LAN_STOP_SHARING
      )) as BackendResponse;
    },

    async newCode() {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.LAN_NEW_CODE
      )) as BackendResponse;
    },

    async addConnection(host: string, port: number, code: string) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.LAN_ADD_CONNECTION,
        host,
        port,
        code
      )) as BackendResponse;
    },

    async removeConnection(dbPath: string) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.LAN_REMOVE_CONNECTION,
        dbPath
      )) as BackendResponse;
    },
  },

  db: {
    async getSchema() {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.DB_SCHEMA
      )) as BackendResponse;
    },

    async create(dbPath: string, countryCode?: string) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.DB_CREATE,
        dbPath,
        countryCode
      )) as BackendResponse;
    },

    async connect(dbPath: string, countryCode?: string) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.DB_CONNECT,
        dbPath,
        countryCode
      )) as BackendResponse;
    },

    async call(method: DatabaseMethod, ...args: unknown[]) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.DB_CALL,
        method,
        ...args
      )) as BackendResponse;
    },

    async bespoke(method: string, ...args: unknown[]) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.DB_BESPOKE,
        method,
        ...args
      )) as BackendResponse;
    },

    async auth(method: string, ...args: unknown[]) {
      return (await ipcRenderer.invoke(
        IPC_ACTIONS.DB_AUTH,
        method,
        ...args
      )) as BackendResponse;
    },
  },

  store: {
    get<K extends keyof ConfigMap>(key: K) {
      return config.get(key);
    },

    set<K extends keyof ConfigMap>(key: K, value: ConfigMap[K]) {
      return config.set(key, value);
    },

    delete(key: keyof ConfigMap) {
      return config.delete(key);
    },
  },
} as const;

contextBridge.exposeInMainWorld('ipc', ipc);
export type IPC = typeof ipc;
