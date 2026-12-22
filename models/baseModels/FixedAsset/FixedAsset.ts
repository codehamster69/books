import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import {
  FiltersMap,
  FormulaMap,
  HiddenMap,
  ListsMap,
  ListViewSettings,
  RequiredMap,
} from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import {
  getTaxBlock,
  getTaxBlockOptions,
} from 'regional/in/depreciation-rules';
import {
  assetFields,
  getBookYear,
  getPostedDepreciation,
  toDay,
  toDepreciableAsset,
} from './data';
import {
  DepreciableAsset,
  getAssetYear,
  getDepreciableAmount,
  getLifeEnd,
} from './depreciation';

export function getAssetStatus(
  asset: DepreciableAsset,
  today = DateTime.local().toISODate()
): string {
  if (asset.saleDate && asset.saleDate <= today) {
    return t`Sold`;
  }
  if (asset.putToUseDate > today) {
    return t`Not in Use`;
  }
  if (
    asset.method === 'Straight Line' &&
    (getLifeEnd(asset) < today ||
      asset.openingDepreciation >= getDepreciableAmount(asset))
  ) {
    return t`Fully Depreciated`;
  }
  return t`In Use`;
}

export class FixedAsset extends Doc {
  assetAccount?: string;
  purchaseDate?: Date;
  putToUseDate?: Date;
  cost?: Money;
  openingDepreciation?: Money;
  openingDate?: Date;
  method?: string;
  usefulLifeYears?: number;
  residualPercent?: number;
  ratePercent?: number;
  depreciationAccount?: string;
  accumulatedDepreciationAccount?: string;
  taxBlock?: string;
  saleDate?: Date;
  saleAmount?: Money;

  asDepreciable(): DepreciableAsset {
    return toDepreciableAsset(this as unknown as Record<string, unknown>);
  }

  async validate() {
    await super.validate();
    const purchase = toDay(this.purchaseDate)!;
    const inUse = toDay(this.putToUseDate)!;
    const opening = toDay(this.openingDate);
    const sale = toDay(this.saleDate);
    const openingDepreciation = this.openingDepreciation ?? this.fyo.pesa(0);
    const fail = (message: string) => {
      throw new ValidationError(message);
    };

    if (!this.cost?.isPositive()) {
      fail(t`Cost must be more than zero.`);
    }
    if (inUse < purchase) {
      fail(t`Put to Use Date is before Purchase Date.`);
    }
    if (openingDepreciation.isNegative()) {
      fail(t`Opening Depreciation cannot be negative.`);
    }
    if (openingDepreciation.isPositive() && !opening) {
      fail(t`Enter the date up to which Opening Depreciation was charged.`);
    }
    if (opening && opening < inUse) {
      fail(t`Opening Date is before Put to Use Date.`);
    }

    if (this.method === 'Straight Line') {
      const life = this.usefulLifeYears ?? 0;
      const residual = this.residualPercent ?? 0;
      if (!(life > 0)) {
        fail(t`Enter the useful life in years.`);
      }
      if (residual < 0 || residual >= 100) {
        fail(t`Residual Value % must be from 0 to below 100.`);
      }
    } else {
      const rate = this.ratePercent ?? 0;
      if (!(rate > 0 && rate <= 100)) {
        fail(t`Enter a depreciation rate from 0 to 100.`);
      }
    }

    const depreciable = getDepreciableAmount(this.asDepreciable());
    if (Math.round(openingDepreciation.float * 100) > depreciable) {
      fail(t`Opening Depreciation is more than the asset can be depreciated.`);
    }

    if (sale && (sale < purchase || (opening && sale < opening))) {
      fail(t`Sale Date is before Purchase Date or Opening Date.`);
    }
    if (this.saleAmount?.isNegative()) {
      fail(t`Sale Amount cannot be negative.`);
    }
    if (this.saleAmount?.isPositive() && !sale) {
      fail(t`Enter the Sale Date.`);
    }
    if (this.taxBlock && !getTaxBlock(this.taxBlock)) {
      fail(t`Choose a tax block from the list.`);
    }

    await this.validateAccounts();
    await this.validatePostedYears();
  }

  async validateAccounts() {
    const check = async (
      name: string | undefined,
      key: 'accountType' | 'rootType',
      value: string,
      message: string
    ) => {
      const [account] = await this.fyo.db.getAllRaw(ModelNameEnum.Account, {
        fields: ['accountType', 'rootType', 'isGroup'],
        filters: { name: name! },
      });
      if (!account || account.isGroup || account[key] !== value) {
        throw new ValidationError(message);
      }
    };
    await check(
      this.assetAccount,
      'accountType',
      'Fixed Asset',
      t`Asset Account must be a Fixed Asset account.`
    );
    await check(
      this.depreciationAccount,
      'rootType',
      'Expense',
      t`Depreciation Account must be an expense account.`
    );
    await check(
      this.accumulatedDepreciationAccount,
      'rootType',
      'Asset',
      t`Accumulated Depreciation Account must be an asset account.`
    );
    if (this.accumulatedDepreciationAccount === this.assetAccount) {
      throw new ValidationError(
        t`Accumulated Depreciation needs its own account.`
      );
    }
  }

  /** A change may not alter a year whose depreciation is already posted. */
  async validatePostedYears() {
    if (this.notInserted) {
      return;
    }
    const [old] = await this.fyo.db.getAllRaw(ModelNameEnum.FixedAsset, {
      fields: assetFields,
      filters: { name: this.name! },
    });
    if (!old) {
      return;
    }
    await this.checkPosted(toDepreciableAsset(old), this.asDepreciable());
  }

  async checkPosted(before: DepreciableAsset, after?: DepreciableAsset) {
    for (const [fyStart, entry] of await getPostedDepreciation(this.fyo)) {
      const { fyEnd } = await getBookYear(
        this.fyo,
        Number(fyStart.slice(0, 4))
      );
      const a = getAssetYear(before, fyStart, fyEnd);
      const b = after ? getAssetYear(after, fyStart, fyEnd) : null;
      if (
        (a?.depreciation ?? 0) !== (b?.depreciation ?? 0) ||
        (after && (a?.removedOnSale ?? 0) !== (b?.removedOnSale ?? 0))
      ) {
        throw new ValidationError(
          t`This changes depreciation already posted in ${entry}. Cancel that entry first.`
        );
      }
    }
  }

  async beforeDelete() {
    await this.checkPosted(this.asDepreciable());
  }

  formulas: FormulaMap = {
    status: {
      formula: () => getAssetStatus(this.asDepreciable()),
      dependsOn: [
        'purchaseDate',
        'putToUseDate',
        'saleDate',
        'method',
        'usefulLifeYears',
        'residualPercent',
        'openingDepreciation',
        'cost',
      ],
    },
    putToUseDate: {
      formula: () => this.putToUseDate || this.purchaseDate,
      dependsOn: ['purchaseDate'],
    },
    depreciationAccount: {
      formula: () =>
        this.depreciationAccount || this.getOnlyAccount('Depreciation'),
      dependsOn: ['assetAccount'],
    },
    accumulatedDepreciationAccount: {
      formula: () =>
        this.accumulatedDepreciationAccount ||
        this.getOnlyAccount('Accumulated Depreciation'),
      dependsOn: ['assetAccount'],
    },
  };

  /** The account of a type, when the books have just one of them. */
  async getOnlyAccount(accountType: string) {
    const accounts = await this.fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name'],
      filters: { accountType, isGroup: false },
      limit: 2,
    });
    return accounts.length === 1 ? (accounts[0].name as string) : undefined;
  }

  required: RequiredMap = {
    usefulLifeYears: () => this.method === 'Straight Line',
    ratePercent: () => this.method === 'Written Down Value',
    openingDate: () => !!this.openingDepreciation?.isPositive(),
  };

  hidden: HiddenMap = {
    usefulLifeYears: () => this.method !== 'Straight Line',
    residualPercent: () => this.method !== 'Straight Line',
    ratePercent: () => this.method !== 'Written Down Value',
  };

  static filters: FiltersMap = {
    assetAccount: () => ({ accountType: 'Fixed Asset', isGroup: false }),
    depreciationAccount: () => ({ rootType: 'Expense', isGroup: false }),
    accumulatedDepreciationAccount: () => ({
      rootType: 'Asset',
      isGroup: false,
    }),
  };

  static lists: ListsMap = {
    taxBlock: () => getTaxBlockOptions(),
  };

  static getListViewSettings(): ListViewSettings {
    return {
      columns: [
        'name',
        {
          label: t`Status`,
          fieldname: 'status',
          fieldtype: 'Data',
          render(doc) {
            const status = getAssetStatus(
              toDepreciableAsset(doc as unknown as Record<string, unknown>)
            );
            return { template: `<span>${status}</span>` };
          },
        },
        'assetAccount',
        'purchaseDate',
        'cost',
      ],
    };
  }
}
