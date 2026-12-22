/**
 * Backups in a folder the user picked: a pen drive, a second disk, an office
 * server, or the folder of a sync app such as Google Drive or OneDrive.
 */
import { randomUUID } from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import { hashFile } from './archive';
import { BackupTarget, parseCopy, ROOT_FOLDER, StoredFile } from './offsite';

export class FolderTarget implements BackupTarget {
  constructor(readonly root: string) {}

  /** The picked folder itself is never created: a missing one means the
   * drive is unplugged, and creating it would fill the wrong disk. */
  async #check() {
    const isFolder = await fs
      .stat(this.root)
      .then((stat) => stat.isDirectory())
      .catch(() => false);
    if (!isFolder) {
      throw new Error(
        `The backup folder ${this.root} is not available. Connect the drive, or choose another folder.`
      );
    }
  }

  async list(): Promise<StoredFile[]> {
    await this.#check();
    const files: StoredFile[] = [];
    // The user may pick the parent, "Ledra Backups" or one company's folder.
    const read = async (folder: string, depth: number) => {
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        const id = path.join(folder, entry.name);
        if (entry.isDirectory()) {
          const inside =
            depth > 0 ||
            entry.name === ROOT_FOLDER ||
            path.basename(folder) === ROOT_FOLDER;
          if (inside && depth < 2) {
            await read(id, depth + 1);
          }
        } else if (entry.isFile()) {
          const file = {
            id,
            folder: path.basename(folder),
            name: entry.name,
            size: 0,
          };
          if (parseCopy(file)) {
            files.push({ ...file, size: (await fs.stat(id)).size });
          }
        }
      }
    };
    await read(this.root, 0);
    return files;
  }

  async upload(folder: string, name: string, file: string) {
    await this.#check();
    const base =
      path.basename(this.root) === ROOT_FOLDER
        ? this.root
        : path.join(this.root, ROOT_FOLDER);
    const parent = path.join(base, folder);
    await fs.ensureDir(parent);
    const pending = path.join(parent, `.${randomUUID()}.partial`);
    try {
      await fs.copyFile(file, pending);
      const handle = await fs.promises.open(pending, 'r+');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      if ((await hashFile(pending)) !== (await hashFile(file))) {
        throw new Error('The copy in the backup folder is not the same.');
      }
      await fs.rename(pending, path.join(parent, name));
    } finally {
      await fs.remove(pending);
    }
  }

  async download(id: string, file: string) {
    await fs.copyFile(id, file);
  }

  async remove(id: string) {
    await fs.remove(id);
  }
}
