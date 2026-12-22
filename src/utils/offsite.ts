import type { OffsiteStatus } from 'main/offsite';
import { t } from 'fyo';
import { isLanPath } from 'utils/lanPath';
import { showToast } from './interactive';
import { unwrap } from './lan';
import { can } from './session';
import { routeTo } from './ui';

export type { OffsiteSource, OffsiteStatus } from 'main/offsite';
export type { OffsiteCopy } from 'backend/backup/offsite';

const DAY = 24 * 60 * 60 * 1000;
const LATE = 3 * DAY;
const REMIND_EVERY = 7 * DAY;
const REMINDED_KEY = 'offsiteBackupReminded';

export async function offsite<T = OffsiteStatus>(
  method: string,
  ...args: unknown[]
): Promise<T> {
  return await unwrap<T>(ipc.offsite(method, ...args));
}

/**
 * On opening a company: says so when copies have stopped leaving this
 * computer, and reminds once a week while none are set up.
 */
export async function remindAboutOffsite(dbPath: string) {
  if (!can('settings') || isLanPath(dbPath)) {
    return;
  }
  const status = await offsite('status');
  const action = async () => {
    await routeTo('/settings?tab=SystemSettings');
  };

  if (!status.drive && !status.folder) {
    const last = Number(localStorage.getItem(REMINDED_KEY) ?? 0);
    if (Date.now() - last > REMIND_EVERY) {
      localStorage.setItem(REMINDED_KEY, String(Date.now()));
      showToast({
        type: 'warning',
        message: t`Your books are only on this computer.`,
        actionText: t`Set Up Backup`,
        action,
        duration: 'very_long',
      });
    }
    return;
  }

  const isLate = (['drive', 'folder'] as const).some((key) => {
    const state = status.company[key];
    return (
      !!status[key] &&
      !!state?.error &&
      Date.now() - Date.parse(state.safeAt ?? '1970-01-01') > LATE
    );
  });
  if (isLate || status.drive?.signInNeeded) {
    showToast({
      type: 'warning',
      message: t`Your backup outside this computer is not working.`,
      actionText: t`Check Backup`,
      action,
      duration: 'very_long',
    });
  }
}
