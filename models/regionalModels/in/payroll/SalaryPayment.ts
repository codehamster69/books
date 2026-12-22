import { Fyo, t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  Action,
  ChangeArg,
  DefaultMap,
  FiltersMap,
  ListViewSettings,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { getDocStatusListColumn, getLedgerLinkAction } from 'models/helpers';
import { LedgerPosting } from 'models/Transactional/LedgerPosting';
import { Transactional } from 'models/Transactional/Transactional';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { getMonthLabel, getPayrollAccount, getUnpaidSalaries } from './data';

/** Salaries of a pay run paid from a bank or cash account. */
export class SalaryPayment extends Transactional {
  payRun?: string;
  month?: string;
  account?: string;
  employees?: Doc[];
  total?: Money;

  getTotal(): Money {
    return (this.employees ?? []).reduce(
      (sum, row) => sum.add((row.amount as Money | undefined) ?? 0),
      this.fyo.pesa(0)
    );
  }

  async change({ changed }: ChangeArg) {
    if (this.submitted) {
      return;
    }
    if (changed === 'payRun' && this.payRun) {
      const unpaid = await getUnpaidSalaries(this.fyo, String(this.payRun));
      this.employees = [];
      for (const [employee, amount] of unpaid) {
        if (amount > 0) {
          this.push('employees', { employee, amount: this.fyo.pesa(amount) });
        }
      }
      const month = await this.fyo.getValue(
        ModelNameEnum.PayRun,
        this.payRun,
        'month'
      );
      this.month = getMonthLabel(String(month));
    }
    this.total = this.getTotal();
  }

  async beforeSync() {
    await super.beforeSync();
    if (!this.submitted) {
      this.total = this.getTotal();
    }
  }

  async validate() {
    if (!this.cancelled) {
      const unpaid = await getUnpaidSalaries(
        this.fyo,
        String(this.payRun),
        String(this.name)
      );
      const seen = new Set<string>();
      for (const row of this.employees ?? []) {
        const employee = String(row.employee);
        const amount = row.amount as Money;
        if (seen.has(employee)) {
          throw new ValidationError(t`${employee} is listed twice.`);
        }
        seen.add(employee);
        const left = unpaid.get(employee) ?? 0;
        if (!amount.isPositive() || amount.gt(left)) {
          throw new ValidationError(
            t`${employee} has ${this.fyo.format(
              this.fyo.pesa(left),
              'Currency'
            )} left to be paid from this pay run.`
          );
        }
      }
    }
    await super.validate();
  }

  async getPosting() {
    const posting = new LedgerPosting(this, this.fyo);
    const total = this.getTotal();
    await posting.debit(getPayrollAccount(this.fyo, 'payableAccount'), total);
    await posting.credit(this.account!, total);
    return posting;
  }

  static defaults: DefaultMap = { date: () => new Date() };

  static filters: FiltersMap = {
    payRun: () => ({ submitted: true, cancelled: false }),
    account: () => ({ accountType: ['in', ['Bank', 'Cash']], isGroup: false }),
  };

  static getActions(fyo: Fyo): Action[] {
    return [getLedgerLinkAction(fyo)];
  }

  static getListViewSettings(): ListViewSettings {
    return {
      columns: ['name', getDocStatusListColumn(), 'date', 'month', 'total'],
    };
  }
}
