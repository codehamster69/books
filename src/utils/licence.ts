import { t } from 'fyo';
import type { LicenceStatus } from 'utils/licence';
import { reactive } from 'vue';

/** This computer's licence status, shared by every screen that shows it. */
export const licence = reactive<{ status: LicenceStatus | null }>({
  status: null,
});

function hasLicenceIpc() {
  return typeof ipc !== 'undefined' && !!ipc.getLicenceStatus;
}

export async function refreshLicence(): Promise<LicenceStatus | null> {
  if (hasLicenceIpc()) {
    licence.status = await ipc.getLicenceStatus();
  }
  return licence.status;
}

/** Resolves to an error message, or null once the key is saved. */
export async function activateLicence(key: string): Promise<string | null> {
  const result = await ipc.activateLicence(key);
  if (result.error !== undefined) {
    return result.error;
  }
  licence.status = result.status;
  return null;
}

export async function removeLicence(): Promise<void> {
  licence.status = await ipc.removeLicence();
}

/** True when the books can be changed (also when licensing is off). */
export function canWrite(): boolean {
  return licence.status?.writable ?? true;
}

/** One-line description of the licence, also used by the app banner. */
export function licenceSummary(status: LicenceStatus | null): string {
  if (!status) {
    return '';
  }
  const days = status.daysLeft ?? 0;
  const expires = status.licence?.expires ?? '';
  switch (status.state) {
    case 'unenforced':
      return t`Licensing is turned off in this build.`;
    case 'trial':
      return t`Free trial: ${days} days left.`;
    case 'trialEnded':
      return t`Your free trial has ended. Your books are read-only until you add a licence key.`;
    case 'active':
      return status.licence?.expires
        ? t`Licence active until ${status.licence.expires}.`
        : t`Licence active.`;
    case 'grace':
      return t`Your licence expired on ${expires}. You can keep working for ${days} more days; renew to avoid read-only mode.`;
    case 'expired':
      return t`Your licence expired on ${expires}. Your books are read-only until you renew.`;
  }
}
