import databaseManager from 'backend/database/manager';
import { app, dialog, shell } from 'electron';
import { autoUpdater, UpdateInfo } from 'electron-updater';
import { emitMainProcessError } from '../backend/helpers';
import { Main } from '../main';
import { DOWNLOAD_URL, PRODUCT_NAME } from '../utils/brand';
import { isNetworkError } from './helpers';

export default function registerAutoUpdaterListeners(main: Main) {
  autoUpdater.autoDownload = false;
  autoUpdater.allowPrerelease = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('error', (error) => {
    if (!main.checkedForUpdate) {
      main.checkedForUpdate = true;
    }

    if (isNetworkError(error)) {
      return;
    }

    emitMainProcessError(error);
  });

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  autoUpdater.on('update-available', async (info: UpdateInfo) => {
    const currentVersion = app.getVersion();
    const nextVersion = info.version;

    // Mac builds are not signed with an Apple Developer ID yet, and macOS
    // refuses to swap in an update that isn't. Send people to the download
    // page instead of downloading an update that can't be installed.
    if (process.platform === 'darwin') {
      const option = await dialog.showMessageBox({
        type: 'info',
        title: 'Update Available',
        message: `${PRODUCT_NAME} ${nextVersion} is available`,
        detail: `You have ${currentVersion}. Download the new version and drag it into Applications to replace this one. Your companies are kept.`,
        buttons: ['Download', 'Later'],
      });

      if (option.response === 0) {
        await shell.openExternal(DOWNLOAD_URL);
      }
      return;
    }

    const isCurrentBeta = currentVersion.includes('beta');
    const isNextBeta = nextVersion.includes('beta');

    let downloadUpdate = true;
    if (!isCurrentBeta && isNextBeta) {
      const option = await dialog.showMessageBox({
        type: 'info',
        title: 'Update Available',
        message: `Download version ${nextVersion}?`,
        buttons: ['Yes', 'No'],
      });

      downloadUpdate = option.response === 0;
    }

    if (!downloadUpdate) {
      return;
    }

    await autoUpdater.downloadUpdate();
  });

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  autoUpdater.on('update-downloaded', async () => {
    const option = await dialog.showMessageBox({
      type: 'info',
      title: 'Update Downloaded',
      message: `Restart ${PRODUCT_NAME} to install update?`,
      buttons: ['Yes', 'No'],
    });

    if (option.response === 1) {
      return;
    }

    await databaseManager.call('close').catch(emitMainProcessError);
    autoUpdater.quitAndInstall();
  });
}
