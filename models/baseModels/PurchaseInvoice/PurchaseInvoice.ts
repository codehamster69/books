import { Fyo, t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { Action, ListViewSettings } from 'fyo/model/types';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getInvoiceActions, getTransactionStatusColumn } from '../../helpers';
import { Invoice } from '../Invoice/Invoice';
import { PurchaseInvoiceItem } from '../PurchaseInvoiceItem/PurchaseInvoiceItem';
import { createBatch } from 'models/inventory/helpers';

export class PurchaseInvoice extends Invoice {
  items?: PurchaseInvoiceItem[];
  billNo?: string;
  billDate?: Date;

  /** Set by importers: historic books may repeat a supplier's bill number. */
  skipDuplicateBillCheck?: boolean;

  /**
   * Refuses a second bill with the same supplier invoice number from the same
   * supplier in one financial year (April to March).
   */
  async validateDuplicateBill(): Promise<void> {
    const normalize = (billNo?: string) => (billNo ?? '').trim().toLowerCase();
    const billNo = normalize(this.billNo);
    if (!billNo || this.isReturn || this.skipDuplicateBillCheck) {
      return;
    }

    const getYear = (date: Date) =>
      DateTime.fromJSDate(date).minus({ months: 3 }).year;
    const year = getYear(new Date((this.billDate || this.date)!));

    const bills = (await this.fyo.db.getAll(ModelNameEnum.PurchaseInvoice, {
      fields: ['name', 'billNo', 'billDate', 'date', 'returnAgainst'],
      filters: { party: this.party!, submitted: true, cancelled: false },
    })) as {
      name: string;
      billNo?: string;
      billDate?: Date;
      date: Date;
      returnAgainst?: string;
    }[];
    const other = bills.find(
      (bill) =>
        bill.name !== this.name &&
        !bill.returnAgainst &&
        normalize(bill.billNo) === billNo &&
        getYear(bill.billDate || bill.date) === year
    );
    if (other) {
      throw new ValidationError(
        t`Supplier invoice ${this.billNo!.trim()} from ${this
          .party!} is already entered in ${other.name} for this financial year.`
      );
    }
  }

  async beforeSubmit(): Promise<void> {
    await this.validateDuplicateBill();
    await super.beforeSubmit();

    if (this.isReturn) {
      return;
    }

    const batchesToCreate: { item: string; batch: string }[] = [];

    for (const item of this.items ?? []) {
      if (!item.item || !item.batch) {
        continue;
      }

      const hasBatch = await this.fyo.getValue(
        ModelNameEnum.Item,
        item.item,
        'hasBatch'
      );

      if (hasBatch) {
        batchesToCreate.push({
          item: item.item,
          batch: item.batch,
        });
      }
    }

    for (const { item, batch } of batchesToCreate) {
      await createBatch(this.fyo, item, batch);
    }
  }

  /** Where the tax on this bill goes: by default, all to the tax accounts. */
  // eslint-disable-next-line @typescript-eslint/require-await
  async getTaxPostings(): Promise<{ account: string; amount: Money }[]> {
    return (this.taxes ?? []).map(({ account, amount }) => ({
      account: account!,
      amount: amount!,
    }));
  }

  /** Tax per unit, by item and batch, that counts in the value of stock. */
  // eslint-disable-next-line @typescript-eslint/require-await
  async getTaxInStockCost(): Promise<Map<string, Money>> {
    return new Map();
  }

  async getPosting() {
    // A return posts on the opposite sides of the original bill. Returns made
    // from a bill carry negative quantities and totals, so their amounts are
    // negated to post positive reversals; a return keyed in with positive
    // amounts posts as is.
    const sign = this.isReturn && this.baseGrandTotal?.isNegative() ? -1 : 1;
    const exchangeRate = (this.exchangeRate ?? 1) * sign;
    const posting: LedgerPosting = new LedgerPosting(this, this.fyo);
    if (this.isReturn) {
      await posting.debit(this.account!, this.baseGrandTotal!.mul(sign));
    } else {
      await posting.credit(this.account!, this.baseGrandTotal!);
    }

    for (const item of this.items!) {
      if (this.isReturn) {
        await posting.credit(item.account!, item.amount!.mul(exchangeRate));
        continue;
      }
      await posting.debit(item.account!, item.amount!.mul(exchangeRate));
    }

    for (const { account, amount } of await this.getTaxPostings()) {
      if (this.isReturn) {
        await posting.credit(account, amount.mul(exchangeRate));
        continue;
      }
      await posting.debit(account, amount.mul(exchangeRate));
    }

    const discountAmount = this.getTotalDiscount();
    const discountAccount = this.fyo.singles.AccountingSettings
      ?.discountAccount as string | undefined;
    if (discountAccount && discountAmount.mul(sign).isPositive()) {
      if (this.isReturn) {
        await posting.debit(discountAccount, discountAmount.mul(exchangeRate));
      } else {
        await posting.credit(discountAccount, discountAmount.mul(exchangeRate));
      }
    }

    await this.postOtherCharges(posting);
    await posting.makeRoundOffEntry();
    return posting;
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getTransactionStatusColumn(),
        'party',
        'date',
        'baseGrandTotal',
        'outstandingAmount',
      ],
    };
  }

  static getActions(fyo: Fyo): Action[] {
    return getInvoiceActions(fyo, ModelNameEnum.PurchaseInvoice);
  }
}
