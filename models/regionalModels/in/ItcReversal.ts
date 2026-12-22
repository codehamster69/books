import { Fyo, t } from 'fyo';
import {
  Action,
  DefaultMap,
  FiltersMap,
  FormulaMap,
  ListViewSettings,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  creditLostAccount,
  creditToReclaimAccount,
  getOrCreateAccount,
} from 'regional/in/gstAccounts';
import {
  getUnpaidCredits,
  isPermanentReversal,
  ItcHeads,
  ReversalReason,
} from 'regional/in/itc';

/**
 * Input tax credit given back to the government, or taken back later. It
 * feeds GSTR-3B Table 4(B) and 4(D)(1), and GSTR-9 Table 7.
 */
export class ItcReversal extends Transactional {
  type?: 'Reverse' | 'Reclaim';
  reason?: ReversalReason;
  purchaseInvoice?: string;
  igst?: Money;
  cgst?: Money;
  sgst?: Money;
  account?: string;

  getTotal(): Money {
    return [this.igst, this.cgst, this.sgst].reduce(
      (sum: Money, value) => sum.add(value ?? 0),
      this.fyo.pesa(0)
    );
  }

  async validate() {
    await super.validate();
    if ([this.igst, this.cgst, this.sgst].some((tax) => tax?.isNegative())) {
      throw new ValidationError(t`Tax amounts can't be less than zero.`);
    }
    if (!this.getTotal().isPositive()) {
      throw new ValidationError(t`Enter the tax to give back or take back.`);
    }
    if (this.type === 'Reclaim' && isPermanentReversal(this.reason!)) {
      throw new ValidationError(
        t`Credit given back for this reason can't be taken back.`
      );
    }
  }

  /** For a bill unpaid for 180 days: what is due on this entry's date. */
  async getDue(head: keyof ItcHeads): Promise<Money | undefined> {
    // Not while saving, which would undo a zero that was typed.
    if (
      this.isSyncing ||
      !this.purchaseInvoice ||
      this.reason !== 'Rule 37' ||
      !this.date
    ) {
      return undefined;
    }
    const [due] = await getUnpaidCredits(
      this.fyo,
      DateTime.fromJSDate(new Date(this.date)).toISODate(),
      this.purchaseInvoice
    );
    return due?.type === this.type ? due[head] : undefined;
  }

  async getPosting() {
    const account =
      this.account ||
      (await getOrCreateAccount(
        this.fyo,
        isPermanentReversal(this.reason!)
          ? creditLostAccount
          : creditToReclaimAccount
      ));
    const posting = new LedgerPosting(this, this.fyo);
    for (const [head, amount] of [
      ['IGST', this.igst],
      ['CGST', this.cgst],
      ['SGST', this.sgst],
    ] as const) {
      if (!amount?.isPositive()) {
        continue;
      }
      if (this.type === 'Reclaim') {
        await posting.debit(head, amount);
        await posting.credit(account, amount);
      } else {
        await posting.credit(head, amount);
        await posting.debit(account, amount);
      }
    }
    return posting;
  }

  formulas: FormulaMap = {
    igst: {
      formula: async () => await this.getDue('igst'),
      dependsOn: ['purchaseInvoice', 'reason', 'type', 'date'],
    },
    cgst: {
      formula: async () => await this.getDue('cgst'),
      dependsOn: ['purchaseInvoice', 'reason', 'type', 'date'],
    },
    sgst: {
      formula: async () => await this.getDue('sgst'),
      dependsOn: ['purchaseInvoice', 'reason', 'type', 'date'],
    },
    total: {
      formula: () => this.getTotal(),
      dependsOn: ['igst', 'cgst', 'sgst'],
    },
  };

  static defaults: DefaultMap = { date: () => new Date() };

  static filters: FiltersMap = {
    purchaseInvoice: () => ({ submitted: true, cancelled: false }),
    account: () => ({
      rootType: ['in', ['Expense', 'Asset']],
      isGroup: false,
    }),
  };

  static getActions(fyo: Fyo): Action[] {
    return [getLedgerLinkAction(fyo)];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        getDocStatusListColumn(),
        'date',
        'type',
        'reason',
        'total',
      ],
    };
  }
}
