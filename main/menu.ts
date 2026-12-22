import { emitMainProcessError } from 'backend/helpers';
import { Menu, MenuItemConstructorOptions } from 'electron';
import type { Main } from '../main';
import { DOCS_URL, PRODUCT_NAME } from '../utils/brand';
import { IPC_CHANNELS } from '../utils/messages';
import { openExternal } from './openExternal';

/** Electron's standard menu, with Ledra's own About, updates and help. */
export function setApplicationMenu(main: Main) {
  const showAbout = (check: boolean) => {
    if (!main.mainWindow) {
      main.createWindow().catch(emitMainProcessError);
      return;
    }
    main.mainWindow.show();
    main.mainWindow.webContents.send(IPC_CHANNELS.SHOW_ABOUT, check);
  };
  const about: MenuItemConstructorOptions[] = [
    { label: `About ${PRODUCT_NAME}`, click: () => showAbout(false) },
    { label: 'Check for Updates…', click: () => showAbout(true) },
  ];
  const separator: MenuItemConstructorOptions = { type: 'separator' };

  const template: MenuItemConstructorOptions[] = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: `${PRODUCT_NAME} Help`, click: () => openExternal(DOCS_URL) },
        ...(main.isMac ? [] : [separator, ...about]),
      ],
    },
  ];
  if (main.isMac) {
    template.unshift({
      label: PRODUCT_NAME,
      submenu: [
        ...about,
        separator,
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
      ],
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
