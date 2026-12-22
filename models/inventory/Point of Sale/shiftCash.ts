import { Fyo, t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';

/** The shop's own cash ledger, which the counter takes its float from. */
export async function getMainCashAccount(fyo: Fyo): Promise<string> {
  const accounts = (await fyo.db.getAll(ModelNameEnum.Account, {
    fields: ['name'],
    filters: { accountType: 'Cash', isGroup: false },
    orderBy: 'created',
    order: 'asc',
  })) as { name: string }[];

  const till = fyo.singles.POSSettings?.cashAccount;
  const names = accounts.map(({ name }) => name).filter((n) => n !== till);
  const name = names.includes('Cash') ? 'Cash' : names[0];
  if (!name) {
    throw new ValidationError(
      t`Make a cash account in Chart of Accounts, apart from the counter's own.`
    );
  }
  return name;
}

/**
 * New companies start with the "Cash In Hand" group as the counter's cash
 * account. Entries on a group are missed by totals that add up ledgers, so
 * the counter gets a ledger of its own inside that group.
 */
export async function ensureCounterCashAccount(fyo: Fyo): Promise<void> {
  const settings = fyo.singles.POSSettings;
  const group = settings?.cashAccount;
  if (
    !settings ||
    !group ||
    !(await fyo.getValue(ModelNameEnum.Account, group, 'isGroup'))
  ) {
    return;
  }

  const name = t`Counter Cash`;
  if (!(await fyo.db.exists(ModelNameEnum.Account, name))) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Account, {
        name,
        parentAccount: group,
        rootType: 'Asset',
        accountType: 'Cash',
      })
      .sync();
  }
  await settings.setAndSync('cashAccount', name);
}

/** Moves the float from the shop's cash to the counter. */
export async function postShiftOpening(fyo: Fyo, float: Money) {
  await postEntry(fyo, [
    [fyo.singles.POSSettings?.cashAccount, float],
    [await getMainCashAccount(fyo), float.neg()],
  ]);
}

/**
 * Empties the counter into the shop's cash. The books say `expected` is in
 * the drawer and `counted` really is: less is a loss, more is a gain.
 */
export async function postShiftClosing(
  fyo: Fyo,
  expected: Money,
  counted: Money
) {
  await postEntry(fyo, [
    [await getMainCashAccount(fyo), counted],
    [fyo.singles.POSSettings?.cashAccount, expected.neg()],
    [fyo.singles.POSSettings?.writeOffAccount, expected.sub(counted)],
  ]);
}

/** Posts a journal entry: positive amounts are debits, negative credits. */
async function postEntry(fyo: Fyo, lines: [string | undefined, Money][]) {
  const accounts = lines
    .filter(([, amount]) => !amount.isZero())
    .map(([account, amount]) => ({
      account,
      debit: amount.isPositive() ? amount : fyo.pesa(0),
      credit: amount.isPositive() ? fyo.pesa(0) : amount.neg(),
    }));
  if (!accounts.length) {
    return;
  }

  const entry = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
  });
  for (const row of accounts) {
    await entry.append('accounts', row);
  }
  await (await entry.sync()).submit();
}
