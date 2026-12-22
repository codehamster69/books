import { Fyo, t } from 'fyo';
import {
  Action,
  ChangeArg,
  DefaultMap,
  FiltersMap,
  HiddenMap,
  ListsMap,
  ListViewSettings,
  RequiredMap,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { Money } from 'pesa';
import {
  checkMonth,
  duesAccounts,
  DuesKind,
  getDues,
  getMonthLabel,
  getMonthOptions,
  getPayrollAccount,
} from './data';

/** Provident fund, ESI, professional tax, welfare fund or TDS paid over. */
export class PayrollDues extends Transactional {
  kind?: DuesKind;
  month?: string;
  account?: string;
  amount?: Money;
  interest?: Money;
  interestAccount?: string;
  total?: Money;
  challanNumber?: string;
  bsrCode?: string;

  async getUnpaid(): Promise<number> {
    const dues = await getDues(this.fyo, this.month!, String(this.name));
    const { amount, paid } = dues.find(({ kind }) => kind === this.kind)!;
    return amount - paid;
  }

  setTotal() {
    this.total = (this.amount ?? this.fyo.pesa(0)).add(this.interest ?? 0);
  }

  async change({ changed }: ChangeArg) {
    if (this.submitted) {
      return;
    }
    if (['kind', 'month'].includes(changed) && this.kind && this.month) {
      this.amount = this.fyo.pesa(Math.max(0, await this.getUnpaid()));
    }
    this.setTotal();
  }

  async beforeSync() {
    await super.beforeSync();
    if (!this.submitted) {
      this.setTotal();
    }
  }

  async validate() {
    const month = checkMonth(this.month);
    if (!this.amount?.isPositive()) {
      throw new ValidationError(t`There is nothing to pay for this month.`);
    }
    if (this.interest?.isPositive() && !this.interestAccount) {
      throw new ValidationError(t`Choose an account for interest and fee.`);
    }
    if (!this.cancelled) {
      const unpaid = await this.getUnpaid();
      if (this.amount.gt(unpaid)) {
        throw new ValidationError(
          t`Only ${this.fyo.format(
            this.fyo.pesa(unpaid),
            'Currency'
          )} is left to pay for ${getMonthLabel(month)}.`
        );
      }
    }
    await super.validate();
  }

  async getPosting() {
    const posting = new LedgerPosting(this, this.fyo);
    await posting.debit(
      getPayrollAccount(this.fyo, duesAccounts[this.kind!]),
      this.amount!
    );
    if (this.interest?.isPositive()) {
      await posting.debit(this.interestAccount!, this.interest);
    }
    await posting.credit(
      this.account!,
      this.amount!.add(this.interest ?? this.fyo.pesa(0))
    );
    return posting;
  }

  required: RequiredMap = {
    challanNumber: () => this.kind === 'TDS' && !!this.submitted,
    bsrCode: () => this.kind === 'TDS' && !!this.submitted,
  };

  hidden: HiddenMap = { bsrCode: () => this.kind !== 'TDS' };

  validations: ValidationMap = {
    bsrCode: (value) => {
      if (value && !/^[0-9]{7}$/.test(String(value))) {
        throw new ValidationError(t`BSR code has 7 digits.`);
      }
    },
    challanNumber: (value) => {
      if (this.kind === 'TDS' && value && !/^[0-9]{5}$/.test(String(value))) {
        throw new ValidationError(t`Challan serial number has 5 digits.`);
      }
    },
  };

  static defaults: DefaultMap = { date: () => new Date() };

  static lists: ListsMap = { month: () => getMonthOptions() };

  static filters: FiltersMap = {
    account: () => ({ accountType: ['in', ['Bank', 'Cash']], isGroup: false }),
    interestAccount: () => ({ rootType: 'Expense', isGroup: false }),
  };

  static getActions(fyo: Fyo): Action[] {
    return [getLedgerLinkAction(fyo)];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'kind',
        getDocStatusListColumn(),
        {
          label: t`For Month`,
          fieldname: 'month',
          fieldtype: 'Data',
          display: (value) => getMonthLabel(String(value)),
        },
        'date',
        'total',
      ],
    };
  }
}
