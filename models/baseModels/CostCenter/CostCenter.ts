import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { FiltersMap, ListViewSettings } from 'fyo/model/types';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';

/**
 * A cost centre (or profit centre): a department, branch, project or
 * vehicle that income and expenses are tracked against. Cost centres can
 * sit under group cost centres; reports roll the children up.
 */
export class CostCenter extends Doc {
  parentCostCenter?: string;
  isGroup?: boolean;

  async validate() {
    await super.validate();
    let parent = this.parentCostCenter;
    const seen = new Set([this.name]);
    while (parent) {
      if (seen.has(parent)) {
        throw new ValidationError(
          t`Cost centre ${this.name!} cannot sit under itself.`
        );
      }
      seen.add(parent);
      parent = (await this.fyo.getValue(
        ModelNameEnum.CostCenter,
        parent,
        'parentCostCenter'
      )) as string | undefined;
    }
  }

  static filters: FiltersMap = {
    parentCostCenter: () => ({ isGroup: true }),
  };

  static getListViewSettings(): ListViewSettings {
    return { columns: ['name', 'parentCostCenter', 'isGroup'] };
  }
}

/** A cost centre and every cost centre under it, at any depth. */
export async function getCostCenterTree(
  fyo: Doc['fyo'],
  costCenter: string
): Promise<string[]> {
  const rows = (await fyo.db.getAllRaw(ModelNameEnum.CostCenter, {
    fields: ['name', 'parentCostCenter'],
    orderBy: 'name',
    order: 'asc',
  })) as { name: string; parentCostCenter: string | null }[];
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (row.parentCostCenter) {
      const list = children.get(row.parentCostCenter) ?? [];
      list.push(row.name);
      children.set(row.parentCostCenter, list);
    }
  }
  const result: string[] = [];
  const queue = [costCenter];
  while (queue.length) {
    const name = queue.shift()!;
    if (result.includes(name)) {
      continue;
    }
    result.push(name);
    queue.push(...(children.get(name) ?? []));
  }
  return result;
}
