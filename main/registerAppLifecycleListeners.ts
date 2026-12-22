import databaseManager from 'backend/database/manager';
import { app } from 'electron';
import installExtension, { VUEJS3_DEVTOOLS } from 'electron-devtools-installer';
import { Main } from '../main';
import { rendererLog } from './helpers';
import { setApplicationMenu } from './menu';
import { emitMainProcessError } from 'backend/helpers';

export default function registerAppLifecycleListeners(main: Main) {
  let quitReady = false;
  let quitting = false;
  app.on('before-quit', (event) => {
    if (
      quitReady ||
      (!databaseManager.hasOpenCompany && !main.offsite?.isBusy)
    ) {
      return;
    }
    event.preventDefault();
    if (quitting) {
      return;
    }
    quitting = true;
    void databaseManager
      .call('close')
      .then(() => {
        // The books are closed; let the last copy leave this computer. If it
        // takes too long, it is made the next time the company is opened.
        main.mainWindow?.hide();
        return main.offsite?.settle(30_000);
      })
      .catch(emitMainProcessError)
      .finally(() => {
        quitReady = true;
        app.quit();
      });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (main.mainWindow === null) {
      main.createWindow().catch((err) => emitMainProcessError(err));
    }
  });

  app.on('ready', () => {
    setApplicationMenu(main);
    if (!main.isDevelopment) {
      main.registerAppProtocol();
    }

    if (main.isDevelopment && !main.isTest) {
      installDevTools(main).catch((err) => emitMainProcessError(err));
    }

    main.createWindow().catch((err) => emitMainProcessError(err));
  });
}

async function installDevTools(main: Main) {
  try {
    await installExtension(VUEJS3_DEVTOOLS);
  } catch (e) {
    rendererLog(main, 'Vue Devtools failed to install', e);
  }
}
