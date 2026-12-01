import { ModelNameEnum } from 'models/types';
import { getRandomString } from 'utils';
import type { DatabaseManager } from '../database/manager';
import type { FieldValueMap } from '../database/types';
import { getDefaultMetaFieldValueMap } from '../helpers';

const retailTables = [
  ModelNameEnum.POSProfile,
  ModelNameEnum.POSOpeningShift,
  ModelNameEnum.POSClosingShift,
  ModelNameEnum.CouponCode,
  ModelNameEnum.AppliedCouponCodes,
  ModelNameEnum.LoyaltyProgram,
  ModelNameEnum.LoyaltyPointEntry,
  ModelNameEnum.PricingRule,
  ModelNameEnum.Lead,
];

async function execute(dm: DatabaseManager) {
  const knex = dm.db!.knex!;
  if (!(await knex.schema.hasTable(ModelNameEnum.SingleValue))) {
    return;
  }

  await knex.transaction(async (trx) => {
    const singleValues = () => trx<FieldValueMap>(ModelNameEnum.SingleValue);
    const setting = {
      parent: ModelNameEnum.AccountingSettings,
      fieldname: 'showRetailFeatures',
    };
    if (await singleValues().where(setting).first('name')) {
      return;
    }

    const enabledRetailSetting = await singleValues()
      .whereRaw('CAST(?? AS REAL) = ?', ['value', 1])
      .andWhere((query) => {
        void query
          .where({ parent: ModelNameEnum.AccountingSettings })
          .whereIn('fieldname', [
            'enableCouponCode',
            'enableLead',
            'enableLoyaltyProgram',
            'enablePointOfSaleWithOutInventory',
            'enablePricingRule',
          ])
          .orWhere({
            parent: ModelNameEnum.InventorySettings,
            fieldname: 'enablePointOfSale',
          });
      })
      .first('name');

    let hasRetailRecords = false;
    for (const table of retailTables) {
      if (
        (await trx.schema.hasTable(table)) &&
        (await trx(table).first('name'))
      ) {
        hasRetailRecords = true;
        break;
      }
    }

    const hasPOSInvoices =
      (await trx.schema.hasColumn(ModelNameEnum.SalesInvoice, 'isPOS')) &&
      (await trx<{ name: string; isPOS: number }>(ModelNameEnum.SalesInvoice)
        .where({ isPOS: 1 })
        .first('name'));

    if (enabledRetailSetting || hasRetailRecords || hasPOSInvoices) {
      await singleValues().insert({
        ...getDefaultMetaFieldValueMap(),
        ...setting,
        name: getRandomString(),
        value: 1,
      });
    }
  });
}

export default { execute, beforeMigrate: true };
