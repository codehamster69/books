import { t } from 'fyo';
import {
  FormulaMap,
  HiddenMap,
  ListsMap,
  ValidationMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import {
  getPanFromGstin,
  getTdsSectionOptions,
  isValidPan,
} from 'regional/in/tds-rules';
import { Party as BaseParty } from 'models/baseModels/Party/Party';
import { GSTType } from './types';
import { PartyRole } from 'models/baseModels/Party/types';

export class Party extends BaseParty {
  gstin?: string;
  role?: PartyRole;
  gstType?: GSTType;
  pan?: string;
  tdsSection?: string;
  loyaltyProgram?: string;

  // eslint-disable-next-line @typescript-eslint/require-await
  async beforeSync() {
    const gstin = this.get('gstin') as string | undefined;
    const gstType = this.get('gstType') as GSTType;

    if (gstin && gstType !== 'Registered Regular') {
      this.gstin = '';
    }

    if (this.pan) {
      this.pan = this.pan.trim().toUpperCase();
    }
  }

  formulas: FormulaMap = {
    ...this.formulas,
    pan: {
      formula: () => {
        if (this.pan) {
          return;
        }
        return getPanFromGstin(this.gstin ?? '') || undefined;
      },
      dependsOn: ['gstin'],
    },
  };

  validations: ValidationMap = {
    ...this.validations,
    pan: (value) => {
      if (value && !isValidPan(String(value))) {
        throw new ValidationError(
          t`PAN ${String(value)} must be 5 letters, 4 digits and a letter.`
        );
      }
    },
  };

  static lists: ListsMap = {
    ...BaseParty.lists,
    tdsSection: () => getTdsSectionOptions(),
  };

  hidden: HiddenMap = {
    gstin: () => (this.gstType as GSTType) !== 'Registered Regular',
    loyaltyProgram: () => {
      if (!this.fyo.singles.AccountingSettings?.enableLoyaltyProgram) {
        return true;
      }
      return this.role === 'Supplier';
    },
    loyaltyPoints: () => !this.loyaltyProgram || this.role === 'Supplier',
  };
}
