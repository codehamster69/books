/** Accounts Ledra opens by itself the first time a GST entry needs them. */
import type { Fyo } from 'fyo';
import { t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';

export const customsDutyAccount = {
  name: 'Customs Duty',
  rootType: 'Expense',
  group: 'Direct Expenses',
};
/** Credit given back that can be claimed again later */
export const creditToReclaimAccount = {
  name: 'GST Credit to Reclaim',
  rootType: 'Asset',
  group: 'Tax Assets',
};
/** Credit lost for good is a cost */
export const creditLostAccount = {
  name: 'GST Credit Not Allowed',
  rootType: 'Expense',
  group: 'Indirect Expenses',
};

export async function getOrCreateAccount(
  fyo: Fyo,
  { name, rootType, group }: { name: string; rootType: string; group: string }
): Promise<string> {
  if (await fyo.db.exists(ModelNameEnum.Account, name)) {
    return name;
  }
  // Charts made for other needs may lack the usual group; then the account
  // goes straight under its root.
  const groups = await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: ['name', 'parentAccount'],
    filters: { rootType, isGroup: true },
  });
  const parent =
    groups.find((row) => row.name === group) ??
    groups.find((row) => !row.parentAccount);
  if (!parent) {
    throw new ValidationError(
      t`Create an account called ${name} in the Chart of Accounts first.`
    );
  }
  await fyo.doc
    .getNewDoc(ModelNameEnum.Account, {
      name,
      rootType,
      parentAccount: parent.name,
      isGroup: false,
    })
    .sync();
  return name;
}
