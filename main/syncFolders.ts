import { app } from 'electron';
import fs from 'fs-extra';
import path from 'path';

export interface SyncFolder {
  name: string;
  path: string;
}

/** Folders of the sync apps found on this computer. */
export async function suggestSyncFolders(): Promise<SyncFolder[]> {
  const home = app.getPath('home');
  const candidates: SyncFolder[] = [];
  const add = (name: string, folder?: string) => {
    if (folder && !candidates.some((other) => other.path === folder)) {
      candidates.push({ name, path: folder });
    }
  };

  if (process.platform === 'darwin') {
    const root = path.join(home, 'Library', 'CloudStorage');
    for (const entry of await fs.readdir(root).catch(() => [])) {
      const folder = path.join(root, entry);
      if (entry.startsWith('GoogleDrive-')) {
        add('Google Drive', path.join(folder, 'My Drive'));
      } else if (entry.startsWith('OneDrive')) {
        add('OneDrive', folder);
      } else if (entry.startsWith('Dropbox')) {
        add('Dropbox', folder);
      }
    }
    add(
      'iCloud Drive',
      path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
    );
  }
  if (process.platform === 'win32') {
    // Google Drive for desktop adds a drive letter, G: unless it is taken.
    for (const letter of 'GHIJKLMNOPQRSTUVWXYZDEF') {
      add('Google Drive', `${letter}:\\My Drive`);
    }
    add('OneDrive', process.env.OneDriveCommercial);
    add('OneDrive', process.env.OneDriveConsumer);
    add('OneDrive', process.env.OneDrive);
    add('iCloud Drive', path.join(home, 'iCloudDrive'));
  }
  add('Google Drive', path.join(home, 'Google Drive', 'My Drive'));
  add('Dropbox', path.join(home, 'Dropbox'));

  const found = await Promise.all(
    candidates.map(({ path: folder }) =>
      fs.access(folder, fs.constants.W_OK).then(
        () => true,
        () => false
      )
    )
  );
  return candidates.filter((_, i) => found[i]);
}
