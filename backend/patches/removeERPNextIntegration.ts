import type { DatabaseManager } from '../database/manager';

async function execute(dm: DatabaseManager) {
  await dm.db!.knex!.transaction(async (trx) => {
    await trx.schema
      .dropTableIfExists('ERPNextSyncQueue')
      .dropTableIfExists('FetchFromERPNextQueue')
      .dropTableIfExists('IntegrationErrorLog');

    if (await trx.schema.hasTable('SingleValue')) {
      await trx('SingleValue')
        .where({ parent: 'ERPNextSyncSettings' })
        .orWhere({
          parent: 'AccountingSettings',
          fieldname: 'enableERPNextSync',
        })
        .orWhere({ parent: 'POSSettings', fieldname: 'itemVisibilityERP' })
        .delete();
    }
  });
}

export default { execute };
