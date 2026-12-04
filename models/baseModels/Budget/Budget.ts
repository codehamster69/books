import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { FiltersMap, FormulaMap, ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';

/**
 * Planned income or expense per account for a period, for the whole
 * company or one cost centre (and the cost centres under it). Compared
 * with actuals in the Budget vs Actual report.
 */
export class Budget extends Doc {
  fromDate?: Date | string;
  toDate?: Date | string;
  costCenter?: string;
  accounts?: Doc[];
  total?: Money;

  async validate() {
    await super.validate();
    const day = (value?: Date | string) =>
      value instanceof Date
        ? value.toISOString().slice(0, 10)
        : String(value ?? '').slice(0, 10);
    if (day(this.toDate) < day(this.fromDate)) {
      throw new ValidationError(t`To Date is before From Date.`);
    }

    const seen = new Set<string>();
    for (const row of this.accounts ?? []) {
      const account = String(row.account);
      if (seen.has(account)) {
        throw new ValidationError(t`Account ${account} is listed twice.`);
      }
      seen.add(account);
      const [raw] = await this.fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['rootType', 'isGroup'],
        filters: { name: account },
      });
      if (
        !raw ||
        raw.isGroup ||
        !['Income', 'Expense'].includes(String(raw.rootType))
      ) {
        throw new ValidationError(
          t`Budget ${account}: choose an income or expense account that is not a group.`
        );
      }
    }
  }

  formulas: FormulaMap = {
    total: {
      formula: () =>
        (this.accounts ?? []).reduce(
          (sum, row) => sum.add((row.amount as Money | undefined) ?? 0),
          this.fyo.pesa(0)
        ),
      dependsOn: ['accounts'],
    },
  };

  static getListViewSettings(): ListViewSettings {
    return { columns: ['name', 'fromDate', 'toDate', 'costCenter', 'total'] };
  }
}

export class BudgetAccount extends Doc {
  static filters: FiltersMap = {
    account: () => ({
      rootType: ['in', ['Income', 'Expense']],
      isGroup: false,
    }),
  };
}
