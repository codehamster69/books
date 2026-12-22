/** The account holding GST owed under reverse charge, paid in cash. */
import type { Fyo } from 'fyo';
import { t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';

export const DEFAULT_RCM_ACCOUNT = 'GST Payable (Reverse Charge)';

export async function getRcmAccount(fyo: Fyo): Promise<string> {
  const account =
    (fyo.singles.AccountingSettings?.rcmAccount as string | undefined) ||
    DEFAULT_RCM_ACCOUNT;
  if (await fyo.db.exists(ModelNameEnum.Account, account)) {
    return account;
  }

  // First bill under reverse charge: open it next to the GST accounts.
  const [group] = await fyo.db.getAllRaw(ModelNameEnum.Account, {
    fields: ['name'],
    filters: { name: 'Duties and Taxes', isGroup: true },
  });
  if (!group || account !== DEFAULT_RCM_ACCOUNT) {
    throw new ValidationError(
      t`Create an account for GST owed under reverse charge and set it in Settings.`
    );
  }
  await fyo.doc
    .getNewDoc(ModelNameEnum.Account, {
      name: DEFAULT_RCM_ACCOUNT,
      rootType: 'Liability',
      parentAccount: group.name,
      accountType: 'Tax',
      isGroup: false,
    })
    .sync();
  return account;
}
