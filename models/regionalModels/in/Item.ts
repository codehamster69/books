import { ListsMap } from 'fyo/model/types';
import { Item as BaseItem } from 'models/baseModels/Item/Item';
import { getTcsSectionOptions } from 'regional/in/tcs-rules';

export class Item extends BaseItem {
  /** Goods under section 394(1) on which TCS is collected when sold */
  tcsSection?: string;

  static lists: ListsMap = {
    ...BaseItem.lists,
    tcsSection: () => getTcsSectionOptions(),
  };
}
