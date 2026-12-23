import { ModelNameEnum } from 'models/types';
import type { DatabaseManager } from '../database/manager';

/**
 * Special allowance goes through the 50% test for PF, ESI and gratuity. It used
 * to be set up as wages in full. Posted pay runs keep what they were posted with.
 */
async function execute(dm: DatabaseManager) {
  if (!dm.db?.schemaMap[ModelNameEnum.SalaryComponent]) {
    return;
  }

  const name = 'Special Allowance';
  const [row] = await dm.db.getAll(ModelNameEnum.SalaryComponent, {
    fields: ['wageKind'],
    filters: { name },
  });
  if (row?.wageKind === 'Wages') {
    await dm.db.update(ModelNameEnum.SalaryComponent, {
      name,
      wageKind: 'Allowance',
    });
  }
}

export default { execute };
