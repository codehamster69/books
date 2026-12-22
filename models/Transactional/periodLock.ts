import { Fyo, t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';

/** The local calendar day of a date, as `YYYY-MM-DD`. */
function toDay(date: Date | string): string {
  return DateTime.fromJSDate(new Date(date)).toISODate();
}

/**
 * Throws if `date` is on or before the day the books are locked up to. The
 * lock is read from the database, not from the cached settings, so that
 * another computer sharing the company sees it at once.
 */
export async function checkPeriodLock(
  fyo: Fyo,
  date: Date | string | undefined,
  voucher: string,
  action: 'submit' | 'cancel'
): Promise<void> {
  if (!date) {
    return;
  }

  const [lock] = await fyo.db.getSingleValues({
    parent: ModelNameEnum.AccountingSettings,
    fieldname: 'booksLockedUpto',
  });
  const lockedUpto = lock?.value as Date | null | undefined;
  if (!lockedUpto || toDay(date) > toDay(lockedUpto)) {
    return;
  }

  const lockedDay = fyo.format(lockedUpto, 'Date');
  const day = fyo.format(new Date(date), 'Date');
  const message =
    action === 'submit'
      ? t`Books are locked up to ${lockedDay}. ${voucher} is dated ${day}, so it cannot be submitted.`
      : t`Books are locked up to ${lockedDay}. ${voucher} is dated ${day}, so it cannot be cancelled.`;
  throw new ValidationError(
    message +
      ' ' +
      t`An Admin can change "Lock Books Up To" in Settings, under General.`
  );
}
