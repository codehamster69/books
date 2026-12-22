import { Doc } from 'fyo/model/doc';
import { ModelNameEnum } from 'models/types';
import { LedgerPosting } from './LedgerPosting';
import { checkPeriodLock } from './periodLock';

/**
 * # Transactional
 *
 * Any model that creates ledger entries on submit should extend the
 * `Transactional` model.
 *
 * Example of transactional models:
 * - Invoice
 * - Payment
 * - JournalEntry
 *
 * Basically it does the following:
 * - `afterSubmit`: create the ledger entries.
 * - `afterCancel`: create reverse ledger entries.
 * - `afterDelete`: delete the normal and reversed ledger entries.
 *
 * `submit` and `cancel` are refused for dates in a locked period, before
 * anything is written. Submitted documents can never be deleted.
 */

export abstract class Transactional extends Doc {
  date?: Date;

  get isTransactional() {
    return true;
  }

  abstract getPosting(): Promise<LedgerPosting | null>;

  async validatePeriodLock(action: 'submit' | 'cancel'): Promise<void> {
    await checkPeriodLock(
      this.fyo,
      this.date,
      `${this.schema.label} ${this.name!}`,
      action
    );
  }

  async submit(): Promise<void> {
    if (!this.submitted && !this.cancelled) {
      await this.validatePeriodLock('submit');
    }
    await super.submit();
  }

  async cancel(): Promise<void> {
    if (this.submitted && !this.cancelled) {
      await this.validatePeriodLock('cancel');
    }
    await super.cancel();
  }

  async validate() {
    await super.validate();
    if (!this.isTransactional) {
      return;
    }

    const posting = await this.getPosting();
    if (posting === null) {
      return;
    }

    posting.validate();
  }

  async afterSubmit(): Promise<void> {
    await super.afterSubmit();
    if (!this.isTransactional) {
      return;
    }

    const posting = await this.getPosting();
    if (posting === null) {
      return;
    }

    await posting.post();
  }

  async afterCancel(): Promise<void> {
    await super.afterCancel();
    if (!this.isTransactional) {
      return;
    }

    const posting = await this.getPosting();
    if (posting === null) {
      return;
    }

    await posting.postReverse();
  }

  async afterDelete(): Promise<void> {
    await super.afterDelete();
    if (!this.isTransactional) {
      return;
    }

    const ledger = ModelNameEnum.AccountingLedgerEntry;
    const ledgerEntryIds = (await this.fyo.db.getAll(ledger, {
      fields: ['name'],
      // Delete the linked reversals before the originals they reference.
      orderBy: 'reverts',
      order: 'desc',
      filters: {
        referenceType: this.schemaName,
        referenceName: this.name!,
      },
    })) as { name: string }[];

    for (const { name } of ledgerEntryIds) {
      // The voucher is already gone, so loading the entry's dynamic link fails.
      await this.fyo.db.delete(ledger, name);
      await this.fyo.doc.observer.trigger(`delete:${ledger}`, name);
    }
  }
}
