import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { ListsMap, ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  getTaxBlock,
  getTaxBlockOptions,
} from 'regional/in/depreciation-rules';

/**
 * A block's written down value on 1 April of the first year Ledra computes,
 * taken from the last income-tax return. Entered once per block.
 */
export class TaxBlockOpening extends Doc {
  taxBlock?: string;
  startYear?: number;
  openingWdv?: Money;

  async validate() {
    await super.validate();
    const block = getTaxBlock(this.taxBlock ?? '');
    if (!block) {
      throw new ValidationError(t`Choose a tax block from the list.`);
    }
    const year = this.startYear ?? 0;
    if (year < 2017 || year > 2100) {
      throw new ValidationError(
        t`Enter the year in which the financial year starts, like 2025.`
      );
    }
    if (this.openingWdv?.isNegative()) {
      throw new ValidationError(t`Opening value cannot be negative.`);
    }
    const rows = await this.fyo.db.getAllRaw(ModelNameEnum.TaxBlockOpening, {
      fields: ['name'],
      filters: { taxBlock: this.taxBlock! },
    });
    if (rows.some((row) => String(row.name) !== String(this.name))) {
      const label = block.label;
      throw new ValidationError(t`${label} already has an opening value.`);
    }
  }

  static lists: ListsMap = {
    taxBlock: () => getTaxBlockOptions(),
  };

  static getListViewSettings(): ListViewSettings {
    return { columns: ['taxBlock', 'startYear', 'openingWdv'] };
  }
}
