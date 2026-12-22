import { emitMainProcessError } from 'backend/helpers';
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdateCheck } from 'utils/ipc/types';
import type { Main } from '../main';
import { isNetworkError } from './helpers';

/**
 * Looks for a newer version. When there is one, the listeners in
 * registerAutoUpdaterListeners.ts download it (Windows and Linux) or point to
 * the download page (Mac).
 */
export async function checkForUpdates(
  main: Main,
  manual: boolean
): Promise<UpdateCheck> {
  main.updateCheck = manual ? 'manual' : 'automatic';
  main.isCheckingForUpdate = true;
  try {
    const result = await autoUpdater.checkForUpdates();
    if (!result) {
      // Not an installed app
      return { status: 'failed' };
    }

    const { version } = result.updateInfo;
    if (!result.isUpdateAvailable) {
      return { status: 'latest', version: app.getVersion() };
    }

    return {
      status: process.platform === 'darwin' ? 'available' : 'downloading',
      version,
    };
  } catch (error) {
    if (isNetworkError(error as Error)) {
      return { status: 'offline' };
    }

    // Nothing the user has to act on, so it is logged without a message.
    emitMainProcessError(error, { notifyUser: false });
    return { status: 'failed' };
  } finally {
    main.isCheckingForUpdate = false;
  }
}
