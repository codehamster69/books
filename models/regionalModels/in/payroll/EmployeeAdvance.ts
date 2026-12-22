import { Fyo, t } from 'fyo';
import {
  Action,
  DefaultMap,
  FiltersMap,
  ListsMap,
  ListViewSettings,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  getAdvances,
  getMonthOptions,
  getPayrollAccount,
  makePayrollAccounts,
} from './data';

/** Money lent to an employee, taken back from the next salaries. */
export class EmployeeAdvance extends Transactional {
  employee?: string;
  amount?: Money;
  account?: string;
  monthlyRecovery?: Money;
  recoverFrom?: string;

  async validate() {
    if (!this.amount?.isPositive()) {
      throw new ValidationError(t`Enter the amount of the advance.`);
    }
    if (!this.monthlyRecovery?.isPositive()) {
      throw new ValidationError(
        t`Enter how much to take back from each salary.`
      );
    }
    await super.validate();
  }

  async beforeSubmit() {
    await super.beforeSubmit();
    await makePayrollAccounts(this.fyo, ['advanceAccount']);
  }

  async beforeCancel() {
    await super.beforeCancel();
    // Once some of it is back in a pay run, the rest can only be recovered.
    const left = (await getAdvances(this.fyo, '9999-12')).get(this.employee!);
    const others = await this.fyo.db.getAllRaw(ModelNameEnum.EmployeeAdvance, {
      fields: ['amount'],
      filters: { employee: this.employee!, submitted: true, cancelled: false },
    });
    const given = others.reduce((sum, row) => sum + Number(row.amount), 0);
    const open = (left ?? []).reduce((sum, row) => sum + row.balance, 0);
    if (given - open > given - this.amount!.float) {
      throw new ValidationError(
        t`Part of this advance is already taken back from salary.`
      );
    }
  }

  async getPosting() {
    const posting = new LedgerPosting(this, this.fyo);
    await posting.debit(
      getPayrollAccount(this.fyo, 'advanceAccount'),
      this.amount!
    );
    await posting.credit(this.account!, this.amount!);
    return posting;
  }

  static defaults: DefaultMap = { date: () => new Date() };

  static lists: ListsMap = { recoverFrom: () => getMonthOptions() };

  static filters: FiltersMap = {
    account: () => ({ accountType: ['in', ['Bank', 'Cash']], isGroup: false }),
  };

  static getActions(fyo: Fyo): Action[] {
    return [getLedgerLinkAction(fyo)];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'employee',
        getDocStatusListColumn(),
        'date',
        'amount',
        'monthlyRecovery',
      ],
    };
  }
}
