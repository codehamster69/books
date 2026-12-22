import { t } from 'fyo';
import { DocValue } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import { ListViewSettings, ValidationMap } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';

export class SalesPerson extends Doc {
  validations: ValidationMap = {
    commissionPercent: (value: DocValue) => {
      if (Number(value) < 0 || Number(value) > 100) {
        throw new ValidationError(t`Commission % must be between 0 and 100.`);
      }
    },
  };

  static getListViewSettings(): ListViewSettings {
    return {
      columns: ['name', 'phone', 'commissionPercent', 'commissionOn'],
    };
  }
}
