import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';

/**
 * The raw materials that make a quantity of a finished item. A Manufacture
 * stock movement that names a bill of materials fills its rows from it.
 */
export class BillOfMaterials extends Doc {
  item?: string;
  quantity?: number;
  items?: Doc[];

  async validate() {
    await super.validate();
    if (!(Number(this.quantity) > 0)) {
      throw new ValidationError(t`Makes Quantity must be more than zero.`);
    }
    if (!this.items?.length) {
      throw new ValidationError(t`Add the raw materials.`);
    }
    const seen = new Set<string>();
    for (const row of this.items) {
      const item = String(row.item);
      if (item === this.item) {
        throw new ValidationError(
          t`${item} cannot be a raw material of itself.`
        );
      }
      if (seen.has(item)) {
        throw new ValidationError(t`${item} is listed twice.`);
      }
      seen.add(item);
      if (!(Number(row.quantity) > 0)) {
        throw new ValidationError(
          t`Quantity of ${item} must be more than zero.`
        );
      }
    }
  }

  static getListViewSettings(): ListViewSettings {
    return { columns: ['name', 'item', 'quantity'] };
  }
}
