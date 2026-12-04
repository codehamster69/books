/** A company opened from another computer is named `lan://<connection id>`. */
export const LAN_PATH_PREFIX = 'lan://';

export function isLanPath(dbPath: string | undefined | null): boolean {
  return !!dbPath && dbPath.startsWith(LAN_PATH_PREFIX);
}
