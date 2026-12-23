import { getDefaultMetaFieldValueMap } from 'backend/helpers';
import {
  defaultSalaryComponents,
  RAISE_ARREARS,
} from 'models/regionalModels/in/payroll/components';
import { ModelNameEnum } from 'models/types';
import type { DatabaseManager } from '../database/manager';

/** Arrears of a raise have a component of their own, as they carry no ESI. */
async function execute(dm: DatabaseManager) {
  const model = ModelNameEnum.SalaryComponent;
  if (!dm.db?.schemaMap[model] || (await dm.db.exists(model, RAISE_ARREARS))) {
    return;
  }
  await dm.db.insert(model, {
    ...getDefaultMetaFieldValueMap(),
    ...defaultSalaryComponents.find(({ name }) => name === RAISE_ARREARS),
  });
}

export default { execute };
