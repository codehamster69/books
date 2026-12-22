// eslint-disable-next-line
require('source-map-support').install({
  handleUncaughtException: false,
  environment: 'node',
});

import './main/migrateLegacyUserData';
import databaseManager from 'backend/database/manager';
import { emitMainProcessError } from 'backend/helpers';
import {
  app,
  BrowserWindow,
  BrowserWindowConstructorOptions,
  net,
  protocol,
  session,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'path';
import { pathToFileURL } from 'url';
import { PRODUCT_NAME } from 'utils/brand';
import { CONTENT_SECURITY_POLICY } from './main/contentSecurityPolicy';
import { openExternal } from './main/openExternal';
import registerAppLifecycleListeners from './main/registerAppLifecycleListeners';
import registerAutoUpdaterListeners from './main/registerAutoUpdaterListeners';
import type { OffsiteBackups } from './main/offsite';
import registerIpcMainActionListeners from './main/registerIpcMainActionListeners';
import registerIpcMainMessageListeners from './main/registerIpcMainMessageListeners';
import registerProcessListeners from './main/registerProcessListeners';

export class Main {
  title = PRODUCT_NAME;
  icon: string;

  winURL = '';
  checkedForUpdate = false;
  isCheckingForUpdate = false;
  updateCheck: 'automatic' | 'manual' = 'automatic';
  mainWindow: BrowserWindow | null = null;
  offsite?: OffsiteBackups;

  WIDTH = 1200;
  HEIGHT = process.platform === 'win32' ? 826 : 800;

  constructor() {
    this.icon = this.isDevelopment
      ? path.resolve('./build/icon.png')
      : path.join(__dirname, 'icons', '512x512.png');

    protocol.registerSchemesAsPrivileged([
      {
        scheme: 'app',
        privileges: { secure: true, standard: true, supportFetchAPI: true },
      },
    ]);

    if (this.isDevelopment) {
      autoUpdater.logger = console;
    }

    // https://github.com/electron-userland/electron-builder/issues/4987
    app.commandLine.appendSwitch('disable-http2');
    autoUpdater.requestHeaders = {
      'Cache-Control':
        'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    };

    this.registerListeners();
    if (this.isMac && this.isDevelopment) {
      app.dock?.setIcon(this.icon);
    }
  }

  // Never in an installed app: these load the dev server and turn the licence
  // check off, and anyone can set an environment variable.
  get isDevelopment() {
    return !app.isPackaged && process.env.NODE_ENV === 'development';
  }

  get isTest() {
    return !app.isPackaged && !!process.env.IS_TEST;
  }

  get isMac() {
    return process.platform === 'darwin';
  }

  get isLinux() {
    return process.platform === 'linux';
  }

  registerListeners() {
    registerIpcMainMessageListeners(this);
    registerIpcMainActionListeners(this);
    registerAutoUpdaterListeners(this);
    registerAppLifecycleListeners(this);
    registerProcessListeners(this);
  }

  getOptions(): BrowserWindowConstructorOptions {
    const preload = path.join(__dirname, 'main', 'preload.js');
    const options: BrowserWindowConstructorOptions = {
      width: this.WIDTH,
      height: this.HEIGHT,
      title: this.title,
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 16, y: 16 },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        preload,
      },
      autoHideMenuBar: true,
      frame: !this.isMac,
      resizable: true,
    };

    if (this.isDevelopment || this.isLinux) {
      Object.assign(options, { icon: this.icon });
    }

    if (this.isLinux) {
      Object.assign(options, {
        icon: path.join(__dirname, '/icons/512x512.png'),
      });
    }

    return options;
  }

  async createWindow() {
    const options = this.getOptions();
    this.mainWindow = new BrowserWindow(options);

    if (this.isDevelopment) {
      this.setViteServerURL();
    }

    this.setMainWindowListeners();
    this.restrictMainWindow(this.mainWindow);
    await this.mainWindow.loadURL(this.winURL);
    if (this.isDevelopment && !this.isTest) {
      this.mainWindow.webContents.openDevTools();
    }
  }

  /** Keeps the window on Ledra's own page, with only the access it uses. */
  restrictMainWindow(window: BrowserWindow) {
    const { webContents } = window;
    webContents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: 'deny' };
    });
    webContents.on('will-navigate', (event) => {
      if (new URL(event.url).origin !== new URL(this.winURL).origin) {
        event.preventDefault();
      }
    });

    const allowed = ['media', 'clipboard-sanitized-write'];
    session.defaultSession.setPermissionRequestHandler(
      (contents, permission, callback) =>
        callback(contents === webContents && allowed.includes(permission))
    );
    session.defaultSession.setPermissionCheckHandler(
      (contents, permission) =>
        contents === webContents && allowed.includes(permission)
    );
  }

  setViteServerURL() {
    let port = 6969;
    let host = '127.0.0.1';

    if (process.env.VITE_PORT && process.env.VITE_HOST) {
      port = Number(process.env.VITE_PORT);
      host = process.env.VITE_HOST;
    }

    // Load the url of the dev server if in development mode
    this.winURL = `http://${host}:${port}/`;
  }

  registerAppProtocol() {
    const root = path.join(__dirname, 'src');
    protocol.handle('app', async (request) => {
      const { pathname } = new URL(request.url);
      const file = path.normalize(
        path.join(root, decodeURIComponent(pathname))
      );
      // Serve only files inside the bundled renderer folder.
      if (!file.startsWith(root + path.sep)) {
        return new Response(null, { status: 404 });
      }
      const response = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, { status: response.status, headers });
    });

    // Use the registered protocol url to load the files.
    this.winURL = 'app://ledra/index.html';
  }

  setMainWindowListeners() {
    if (this.mainWindow === null) {
      return;
    }

    const window = this.mainWindow;
    let closing = false;
    let readyToClose = false;
    window.on('close', (event) => {
      if (readyToClose || !databaseManager.hasOpenCompany) {
        return;
      }

      event.preventDefault();
      if (closing) {
        return;
      }

      closing = true;
      void databaseManager
        .call('close')
        .catch(emitMainProcessError)
        .finally(() => {
          readyToClose = true;
          if (!window.isDestroyed()) {
            window.close();
          }
        });
    });

    this.mainWindow.on('closed', () => {
      this.mainWindow = null;
    });

    this.mainWindow.webContents.on('did-fail-load', () => {
      this.mainWindow!.loadURL(this.winURL).catch((err) =>
        emitMainProcessError(err)
      );
    });
  }
}

export default new Main();
