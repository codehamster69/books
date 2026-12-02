import { app } from 'electron';
import { CUSTOM_EVENTS, IPC_CHANNELS } from 'utils/messages';
import { Main } from '../main';

export default function registerProcessListeners(main: Main) {
  if (main.isDevelopment) {
    if (process.platform === 'win32') {
      process.on('message', (data) => {
        if (data === 'graceful-exit') {
          app.quit();
        }
      });
    } else {
      process.on('SIGTERM', () => {
        app.quit();
      });
    }
  }

  // Errors can happen before the window exists (or after it closes); log
  // them instead of throwing again from the handler, which hides the cause.
  const report = (error: unknown, more?: unknown) => {
    const window = main.mainWindow;
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.LOG_MAIN_PROCESS_ERROR, error, more);
      return;
    }
    // eslint-disable-next-line no-console
    console.error(error, more ?? '');
  };

  process.on(CUSTOM_EVENTS.MAIN_PROCESS_ERROR, (error, more) =>
    report(error, more)
  );

  process.on('unhandledRejection', (error) => report(error));

  process.on('uncaughtException', (error) => {
    report(error);
    setTimeout(() => process.exit(1), 10000);
  });
}
