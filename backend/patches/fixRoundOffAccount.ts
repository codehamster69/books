import { ModelNameEnum } from '../../models/types';
import { getRandomString } from 'utils';
import { DatabaseManager } from '../database/manager';
import { getDefaultMetaFieldValueMap } from '../helpers';

const FIELDNAME = 'roundOffAccount';

async function execute(dm: DatabaseManager) {
  const db = dm.db!;
  const knex = db.knex!;
  const parent = ModelNameEnum.AccountingSettings;
  const accounts = await db.getSingleValues(FIELDNAME);
  const candidates = accounts
    .filter(({ parent: schemaName }) => schemaName === parent)
    .map(({ value }) => value as string)
    .concat('Round Off', 'Rounded Off');
  const existing = await knex(ModelNameEnum.Account)
    .whereIn('name', candidates)
    .pluck('name');
  const roundOffAccount = candidates.find((name) => existing.includes(name));
  if (await knex.schema.hasTable('AuditLog')) {
    await db.delete(parent, FIELDNAME);
    if (roundOffAccount) {
      await db.insert(parent, { roundOffAccount });
    }
    return;
  }

  // The pre-migration patch can run before the legacy ledger is anchored.
  await knex.transaction(async (trx) => {
    await trx('SingleValue').where({ parent, fieldname: FIELDNAME }).delete();
    if (roundOffAccount) {
      await trx('SingleValue').insert({
        ...getDefaultMetaFieldValueMap(),
        name: getRandomString(),
        parent,
        fieldname: FIELDNAME,
        value: roundOffAccount,
      });
    }
  });
}

export default { execute, beforeMigrate: true };
