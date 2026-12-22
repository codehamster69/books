import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { DefaultMap, FiltersMap, ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { Frequency, getFirstOccurrence, RecurringType } from './recurring';

function toDay(date: Date): string {
  return DateTime.fromJSDate(date).toISODate();
}

export class RecurringVoucher extends Doc {
  voucherType?: RecurringType;
  sourceName?: string;
  frequency?: Frequency;
  startDate?: Date;
  endDate?: Date;
  nextDate?: Date;

  async validate() {
    await super.validate();

    if (this.endDate && toDay(this.endDate) < toDay(this.startDate!)) {
      throw new ValidationError(t`End Date cannot be before Start Date.`);
    }

    const [stored] = this.notInserted
      ? []
      : ((await this.fyo.db.getAllRaw(ModelNameEnum.RecurringVoucher, {
          fields: ['voucherType', 'sourceName', 'frequency', 'startDate'],
          filters: { name: this.name! },
        })) as Record<string, string>[]);

    if (
      stored?.sourceName !== this.sourceName ||
      stored?.voucherType !== this.voucherType
    ) {
      await this.validateSource();
    }

    const startDate = toDay(this.startDate!);
    if (
      !this.nextDate ||
      stored?.startDate !== startDate ||
      stored?.frequency !== this.frequency
    ) {
      await this.setNextDate(startDate);
    }
  }

  async validateSource() {
    const isJournal = this.voucherType === ModelNameEnum.JournalEntry;
    const [source] = (await this.fyo.db.getAllRaw(this.voucherType!, {
      fields: [
        'submitted',
        'cancelled',
        ...(isJournal ? [] : ['returnAgainst']),
      ],
      filters: { name: this.sourceName! },
    })) as Record<string, unknown>[];

    if (!source?.submitted || source.cancelled || source.returnAgainst) {
      throw new ValidationError(
        t`Pick a submitted voucher that is not cancelled or a return.`
      );
    }
  }

  /** The first date of the schedule that has no voucher yet. */
  async setNextDate(startDate: string) {
    let from = startDate;
    if (!this.notInserted) {
      for (const schemaName of [
        ModelNameEnum.SalesInvoice,
        ModelNameEnum.PurchaseInvoice,
        ModelNameEnum.JournalEntry,
      ]) {
        const [last] = (await this.fyo.db.getAllRaw(schemaName, {
          fields: ['recurringDate'],
          filters: { recurringVoucher: this.name! },
          orderBy: 'recurringDate',
          order: 'desc',
          limit: 1,
        })) as { recurringDate: string }[];
        if (!last?.recurringDate) {
          continue;
        }

        const after = DateTime.fromISO(last.recurringDate)
          .plus({ days: 1 })
          .toISODate();
        from = after > from ? after : from;
      }
    }

    this.nextDate = DateTime.fromISO(
      getFirstOccurrence(startDate, this.frequency!, from)
    ).toJSDate();
  }

  static defaults: DefaultMap = {
    startDate: () => new Date(),
  };

  static filters: FiltersMap = {
    sourceName: () => ({ submitted: true, cancelled: false }),
  };

  static getListViewSettings(): ListViewSettings {
    return {
      columns: ['name', 'voucherType', 'frequency', 'nextDate', 'enabled'],
    };
  }
}
