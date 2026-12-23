import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { FiltersMap, ListsMap, ValidationMap } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { Money } from 'pesa';
import { payrollRules } from 'regional/in/payroll-rules';
import { makePayrollAccounts, PayrollAccount } from './data';
import { getStateOptions } from './states';

/** How the business pays its staff, and what it is registered for. */
export class PayrollSettings extends Doc {
  hasPf?: boolean;
  pfCode?: string;
  hasLowerPfRate?: boolean;
  hasEsi?: boolean;
  esiCode?: string;
  state?: string;
  deductPt?: boolean;
  hasLwf?: boolean;
  hasShopFund?: boolean;
  dayBasis?: 'Calendar' | '30' | '26';
  hoursPerDay?: number;
  bonusPercent?: number;
  minimumWage?: Money;

  validations: ValidationMap = {
    hoursPerDay: (value) => {
      if (!(Number(value) > 0 && Number(value) <= 24)) {
        throw new ValidationError(t`Enter the working hours of a day.`);
      }
    },
    bonusPercent: (value) => {
      const { minimumPercent, maximumPercent } = payrollRules.bonus;
      if (Number(value) < minimumPercent || Number(value) > maximumPercent) {
        throw new ValidationError(
          t`Yearly bonus is between ${minimumPercent}% and ${maximumPercent}%.`
        );
      }
    },
  };

  hidden = {
    pfCode: () => !this.hasPf,
    hasLowerPfRate: () => !this.hasPf,
    esiCode: () => !this.hasEsi,
    hasShopFund: () => !this.hasLwf || this.state !== 'Kerala',
  };

  /** An Admin saves these, so people who only run pay need not add accounts. */
  async afterSync() {
    await super.afterSync();
    const keys: PayrollAccount[] = [
      'salaryAccount',
      'payableAccount',
      'tdsAccount',
      'advanceAccount',
    ];
    if (this.hasPf) {
      keys.push('pfAccount', 'employerPfAccount');
    }
    if (this.hasEsi) {
      keys.push('esiAccount', 'employerEsiAccount');
    }
    if (this.deductPt) {
      keys.push('ptAccount');
    }
    if (this.hasLwf) {
      keys.push('lwfAccount', 'employerLwfAccount');
    }
    await makePayrollAccounts(this.fyo, keys);
  }

  static lists: ListsMap = { state: () => getStateOptions() };

  static filters: FiltersMap = {
    ...Object.fromEntries(
      [
        'salaryAccount',
        'employerPfAccount',
        'employerEsiAccount',
        'employerLwfAccount',
      ].map((key) => [key, () => ({ rootType: 'Expense', isGroup: false })])
    ),
    ...Object.fromEntries(
      [
        'payableAccount',
        'pfAccount',
        'esiAccount',
        'ptAccount',
        'lwfAccount',
        'tdsAccount',
      ].map((key) => [key, () => ({ rootType: 'Liability', isGroup: false })])
    ),
    advanceAccount: () => ({ rootType: 'Asset', isGroup: false }),
  };
}
