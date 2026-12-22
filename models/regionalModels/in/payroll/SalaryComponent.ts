import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { FiltersMap, HiddenMap, ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';

/** One kind of pay or deduction, and how the law treats it. */
export class SalaryComponent extends Doc {
  type?: 'Earning' | 'Deduction';
  account?: string;

  async validate() {
    await super.validate();
    if (this.type === 'Deduction' && !this.account) {
      throw new ValidationError(
        t`Choose the account that the deducted money goes to.`
      );
    }
  }

  hidden: HiddenMap = {
    wageKind: () => this.type === 'Deduction',
    taxTreatment: () => this.type === 'Deduction',
    dependsOnDays: () => this.type === 'Deduction',
  };

  static filters: FiltersMap = {
    account: (doc) => ({
      rootType: [
        'in',
        doc.type === 'Deduction'
          ? ['Asset', 'Liability', 'Income', 'Expense']
          : ['Expense', 'Liability'],
      ],
      isGroup: false,
    }),
  };

  static getListViewSettings(): ListViewSettings {
    return { columns: ['name', 'type', 'wageKind', 'taxTreatment'] };
  }
}
