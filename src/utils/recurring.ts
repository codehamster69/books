import { Fyo, t } from 'fyo';
import { runRecurringVouchers } from 'models/baseModels/RecurringVoucher/recurring';
import { ModelNameEnum } from 'models/types';
import { showToast } from './interactive';
import { canWrite } from './licence';
import { backendMessage, can } from './session';

/**
 * Start-up work for recurring vouchers. Skipped when the books are read-only
 * for this licence or the signed-in user cannot change schedules.
 */
export async function makeRecurringVouchers(fyo: Fyo) {
  if (!canWrite() || !can('edit', ModelNameEnum.RecurringVoucher)) {
    return;
  }

  try {
    const { made, failed } = await runRecurringVouchers(fyo);
    const lines: string[] = [];
    if (made.length) {
      const names = made.slice(0, 5).map((m) => m.name);
      if (made.length > names.length) {
        names.push('...');
      }
      lines.push(
        t`Recurring vouchers made: ${made.length} (${names.join(', ')}).`
      );
    }
    for (const { recurring, message } of failed.slice(0, 3)) {
      lines.push(`${recurring}: ${backendMessage(message)}`);
    }
    if (failed.length > 3) {
      lines.push(t`${failed.length - 3} more could not be made.`);
    }

    if (lines.length) {
      showToast({
        type: failed.length ? 'warning' : 'success',
        message: lines.join(' '),
        duration: 'long',
      });
    }
  } catch (error) {
    showToast({
      type: 'warning',
      message: t`Could not make recurring vouchers: ${backendMessage(error)}`,
      duration: 'long',
    });
  }
}
