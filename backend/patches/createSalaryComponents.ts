import { getDefaultMetaFieldValueMap } from 'backend/helpers';
import { defaultSalaryComponents } from 'models/regionalModels/in/payroll/components';
import { ModelNameEnum } from 'models/types';
import type { DatabaseManager } from '../database/manager';

/** Gives Indian companies, new and old, the usual salary components. */
async function execute(dm: DatabaseManager) {
  if (!dm.db?.schemaMap[ModelNameEnum.SalaryComponent]) {
    return;
  }

  for (const component of defaultSalaryComponents) {
    if (!(await dm.db.exists(ModelNameEnum.SalaryComponent, component.name))) {
      await dm.db.insert(ModelNameEnum.SalaryComponent, {
        ...getDefaultMetaFieldValueMap(),
        ...component,
      });
    }
  }
}

export default { execute };
