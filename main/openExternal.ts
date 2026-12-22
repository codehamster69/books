import { emitMainProcessError } from 'backend/helpers';
import { shell } from 'electron';

/**
 * Opens a web page or email draft. Other schemes (file:, smb:, ms-*:) can run
 * programs on the computer, so they are ignored.
 */
export function openExternal(link: string) {
  let protocol: string;
  try {
    protocol = new URL(link).protocol;
  } catch {
    return;
  }
  if (protocol === 'https:' || protocol === 'mailto:') {
    shell.openExternal(link).catch((err) => emitMainProcessError(err));
  }
}
