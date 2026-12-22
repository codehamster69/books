import type { ConfigFile } from 'fyo/core/types';

/**
 * Adds the company just opened to the saved list, or updates it there. The
 * file decides which entry it is, not the company id: a restored or copied
 * file has the same id as the original, and both must stay in the list.
 */
export function withConfigFile(
  files: ConfigFile[],
  opened: ConfigFile
): ConfigFile[] {
  const known = files.some(({ dbPath }) => dbPath === opened.dbPath);
  return known
    ? files.map((file) =>
        file.dbPath === opened.dbPath ? { ...file, ...opened } : file
      )
    : [...files, opened];
}
