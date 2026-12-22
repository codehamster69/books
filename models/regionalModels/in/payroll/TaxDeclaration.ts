import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  HiddenMap,
  ListsMap,
  ListViewSettings,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';
import { isValidPan } from 'regional/in/tds-rules';
import { getTaxYearOptions } from './data';

/** What an employee told the business for the income tax on their salary. */
export class TaxDeclaration extends Doc {
  employee?: string;
  taxYear?: string;
  regime?: 'New' | 'Old';
  hasFixedTds?: boolean;

  async validate() {
    await super.validate();
    if (!/^\d{4}-\d{2}$/.test(this.taxYear ?? '')) {
      throw new ValidationError(t`Choose a tax year from the list.`);
    }
    const rows = await this.fyo.db.getAllRaw(ModelNameEnum.TaxDeclaration, {
      fields: ['name'],
      filters: { employee: this.employee!, taxYear: this.taxYear! },
    });
    if (rows.some((row) => String(row.name) !== String(this.name))) {
      throw new ValidationError(
        t`${this.employee!} already has tax details for ${this.taxYear!}.`
      );
    }
  }

  #isNew = () => this.regime !== 'Old';

  hidden: HiddenMap = {
    ...Object.fromEntries(
      [
        'rentPaid',
        'landlordPan',
        'metro',
        'savings',
        'healthInsurance',
        'homeLoanInterest',
        'otherDeductions',
      ].map((key) => [key, this.#isNew])
    ),
    fixedTds: () => !this.hasFixedTds,
  };

  validations: ValidationMap = {
    landlordPan: (value) => {
      if (value && !isValidPan(String(value))) {
        throw new ValidationError(t`PAN looks like ABCPK1234F.`);
      }
    },
  };

  static lists: ListsMap = { taxYear: () => getTaxYearOptions() };

  static getListViewSettings(): ListViewSettings {
    return { columns: ['employee', 'taxYear', 'regime'] };
  }
}
