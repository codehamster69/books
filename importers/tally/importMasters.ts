import type { Fyo } from 'fyo';
import type { DocValueMap } from 'fyo/core/types';
import type { Doc } from 'fyo/model/doc';
import { DuplicateEntryError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import type {
  AccountRootType,
  AccountType,
} from 'models/baseModels/Account/types';
import { unitsFromParts, unitsToDecimal } from 'utils/exactMoney';
import type { TallyGroup, TallyMasters } from './masters';

import { withImportQueue, saveVoucherMapping } from './voucherContext';

export const TALLY_OPENING_REFERENCE = 'Tally Masters Opening';

type Doctype =
  | 'Account'
  | 'UOM'
  | 'ItemGroup'
  | 'Item'
  | 'Address'
  | 'Party'
  | 'JournalEntry'
  | 'JournalEntryAccount'
  | 'AccountingLedgerEntry';

interface AccountInfo {
  name: string;
  isGroup: boolean;
  parentAccount: string | null;
  rootType: AccountRootType;
  accountType?: AccountType;
}

interface MappedGroup {
  account: AccountInfo;
  defaultType?: AccountType;
}

export interface TallyImportResult {
  counts: Record<Doctype, { created: number; skippedExisting: number }>;
  groupMapping: Record<string, string>;
  ledgerMapping: Record<string, string>;
  warnings: string[];
  voucherTypes?: TallyGroup[];
  openingDate: string;
  openingJournalEntry?: string;
  /** Credit minus debit before the offsetting Temporary Opening row. */
  openingDifference: string;
  reconciliation: {
    tallyName: string;
    account: string;
    /** Both balances use Tally's convention (credit minus debit). */
    tallyOpening: string;
    ledraBalance: string;
    mismatch: boolean;
  }[];
  stockOpenings: { name: string; quantity: string; value: string }[];
}

// [India chart group, default account type for its Tally descendants]
export const reservedGroups = new Map<string, [string, AccountType?]>([
  ['Capital Account', ['Capital Account', 'Equity']],
  ['Reserves & Surplus', ['Reserves and Surplus', 'Equity']],
  ['Loans (Liability)', ['Loans (Liabilities)']],
  ['Secured Loans', ['Loans (Liabilities)']],
  ['Unsecured Loans', ['Loans (Liabilities)']],
  ['Bank OD A/c', ['Loans (Liabilities)', 'Bank']],
  ['Current Liabilities', ['Current Liabilities']],
  ['Provisions', ['Current Liabilities']],
  ['Duties & Taxes', ['Duties and Taxes', 'Tax']],
  ['Sundry Creditors', ['Accounts Payable', 'Payable']],
  ['Fixed Assets', ['Fixed Assets', 'Fixed Asset']],
  ['Investments', ['Investments']],
  ['Current Assets', ['Current Assets']],
  ['Bank Accounts', ['Bank Accounts', 'Bank']],
  ['Cash-in-Hand', ['Cash In Hand', 'Cash']],
  ['Deposits (Asset)', ['Securities and Deposits']],
  ['Loans & Advances (Asset)', ['Loans and Advances (Assets)']],
  ['Stock-in-Hand', ['Stock Assets', 'Stock']],
  ['Sundry Debtors', ['Accounts Receivable', 'Receivable']],
  ['Misc. Expenses (ASSET)', ['Current Assets']],
  ['Suspense A/c', ['Suspense A/c']],
  ['Branch / Divisions', ['Branch / Divisions']],
  ['Sales Accounts', ['Direct Income', 'Income Account']],
  ['Purchase Accounts', ['Direct Expenses', 'Expense Account']],
  ['Direct Incomes', ['Direct Income', 'Income Account']],
  ['Indirect Incomes', ['Indirect Income', 'Income Account']],
  ['Direct Expenses', ['Direct Expenses', 'Expense Account']],
  ['Indirect Expenses', ['Indirect Expenses', 'Expense Account']],
]);

const suspense = 'Suspense A/c';
const profitAndLoss = 'Profit & Loss A/c';
const temporaryOpening = 'Temporary Opening';

function getOpeningDate(masters: TallyMasters, openingDate?: string | Date) {
  const today = DateTime.now().setZone('Asia/Kolkata');
  const fiscalYear = today.month < 4 ? today.year - 1 : today.year;
  const date =
    openingDate instanceof Date
      ? DateTime.fromJSDate(openingDate)
      : DateTime.fromISO(
          openingDate ?? masters.booksFrom ?? `${fiscalYear}-04-01`
        );
  if (!date.isValid) {
    throw new Error('Invalid Tally opening date');
  }
  return date.startOf('day');
}

function sortGroups(groups: TallyGroup[]): TallyGroup[] {
  const names = new Set(groups.map(({ name }) => name));
  const children = new Map<string, TallyGroup[]>();
  const ordered: TallyGroup[] = [];
  for (const group of groups) {
    if (!names.has(group.parent)) {
      ordered.push(group);
      continue;
    }
    const siblings = children.get(group.parent) ?? [];
    siblings.push(group);
    children.set(group.parent, siblings);
  }

  for (let index = 0; index < ordered.length; index++) {
    const descendants = children.get(ordered[index].name) ?? [];
    for (const child of descendants) {
      ordered.push(child);
    }
  }

  if (ordered.length !== groups.length) {
    throw new Error('Tally groups contain a parent cycle');
  }
  return ordered;
}

export async function importTallyMasters(
  fyo: Fyo,
  masters: TallyMasters,
  options: { openingDate?: string | Date } = {}
): Promise<TallyImportResult> {
  return withImportQueue(fyo, () =>
    runImport(fyo, masters, options.openingDate)
  );
}

async function runImport(
  fyo: Fyo,
  masters: TallyMasters,
  openingDate?: string | Date
): Promise<TallyImportResult> {
  const date = getOpeningDate(masters, openingDate);
  const source = masters.source ?? 'Tally';
  const zero = fyo.pesa(0);
  const { precision } = zero.internal;
  for (const entries of [
    masters.groups,
    masters.ledgers,
    masters.units,
    masters.stockGroups,
    masters.stockItems,
  ]) {
    if (new Set(entries.map(({ name }) => name)).size !== entries.length) {
      throw new Error(
        'Tally export contains duplicate names within a master type'
      );
    }
  }

  const openings = masters.ledgers.map((ledger) => {
    const amount = ledger.openingBalance.trim();
    if (
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount) ||
      /[1-9]/.test(amount.split('.')[1]?.slice(precision) ?? '')
    ) {
      throw new Error(
        `Invalid or unrepresentable Tally opening balance for "${ledger.name}": ${amount}`
      );
    }

    return { ledger, amount: fyo.pesa(amount.replace(/^\+/, '')) };
  });
  const difference = openings.reduce(
    (sum, { amount }) => sum.add(amount),
    zero
  );
  const warnings = [...(masters.warnings ?? [])];
  const counts: TallyImportResult['counts'] = {
    Account: { created: 0, skippedExisting: 0 },
    UOM: { created: 0, skippedExisting: 0 },
    ItemGroup: { created: 0, skippedExisting: 0 },
    Item: { created: 0, skippedExisting: 0 },
    Address: { created: 0, skippedExisting: 0 },
    Party: { created: 0, skippedExisting: 0 },
    JournalEntry: { created: 0, skippedExisting: 0 },
    JournalEntryAccount: { created: 0, skippedExisting: 0 },
    AccountingLedgerEntry: { created: 0, skippedExisting: 0 },
  };

  const created: Doc[] = [];
  const accountRows = (await fyo.db.getAll('Account', {
    fields: ['name', 'isGroup', 'parentAccount', 'rootType', 'accountType'],
  })) as unknown as AccountInfo[];
  const accounts = new Map(
    accountRows.map((account) => [account.name, account])
  );
  const rawNames = new Set([
    ...masters.groups.map(({ name }) => name),
    ...masters.ledgers.map(({ name }) => name),
  ]);
  const groups = new Map<string, MappedGroup>();
  const ledgers = new Map<string, AccountInfo>();

  async function create(doctype: Doctype, data: DocValueMap) {
    const doc = fyo.doc.getNewDoc(doctype, data, false);
    if (doctype === 'Account' && !data.parentAccount) {
      // The India chart has no Equity root; setup uses the same parentless
      // structure for the other roots before the parent requirement activates.
      doc.required = { ...doc.required, parentAccount: () => false };
    }
    created.push(doc);
    try {
      await doc.sync();
    } catch (error) {
      if (
        error instanceof DuplicateEntryError &&
        error.more.schemaName === doctype
      ) {
        // A concurrent writer owns that name. A duplicate child row, on the
        // other hand, can happen after this run has inserted the journal.
        created.pop();
      }
      throw error;
    }
    counts[doctype].created++;
    return doc;
  }

  async function ensure(
    doctype: 'UOM' | 'ItemGroup' | 'Item',
    name: string,
    data: DocValueMap
  ) {
    if (await fyo.db.exists(doctype, name)) {
      counts[doctype].skippedExisting++;
    } else {
      await create(doctype, { name, ...data });
    }
  }

  async function mapAccount(
    tallyName: string,
    isGroup: boolean,
    parent?: AccountInfo,
    type?: AccountType
  ): Promise<AccountInfo> {
    const rootType = parent?.rootType ?? 'Equity';
    const parentAccount = parent?.name ?? null;
    let name = tallyName;
    let existing = accounts.get(name);
    for (let index = 1; ; index++) {
      if (name === tallyName || !rawNames.has(name)) {
        if (
          !existing ||
          (existing.isGroup === isGroup &&
            (existing.parentAccount || null) === parentAccount &&
            existing.rootType === rootType &&
            (!type ||
              existing.accountType === type ||
              // Income and expense types are only a default; a chart account
              // like "Office Rent" (no type) or "Rounded Off" is the same one.
              (!isGroup &&
                (type === 'Expense Account' || type === 'Income Account'))))
        ) {
          break;
        }
      }
      name = `${tallyName} (${source}${index === 1 ? '' : ` ${index}`})`;
      existing = accounts.get(name);
    }
    if (name !== tallyName) {
      warnings.push(`Account name clash: "${tallyName}" mapped to "${name}"`);
    }

    if (existing) {
      counts.Account.skippedExisting++;
      return existing;
    }

    const account = {
      name,
      isGroup,
      parentAccount,
      rootType,
      accountType: type,
    };
    await create('Account', account);
    accounts.set(name, account);
    return account;
  }

  function chartGroup(name: string) {
    const account = accounts.get(name);
    if (!account?.isGroup) {
      throw new Error(`Tally import requires the India chart group "${name}"`);
    }
    return account;
  }

  async function resolveReserved(name: string): Promise<MappedGroup> {
    const mapped = groups.get(name);
    if (mapped) {
      return mapped;
    }

    const [target, defaultType] = reservedGroups.get(name)!;
    const current = accounts.get(target);
    let account: AccountInfo;
    if (
      current?.isGroup &&
      name !== suspense &&
      name !== 'Branch / Divisions'
    ) {
      account = current;
    } else if (name === 'Reserves & Surplus') {
      account = await mapAccount(
        target,
        true,
        chartGroup('Capital Account'),
        defaultType
      );
    } else if (name === suspense || name === 'Branch / Divisions') {
      account = await mapAccount(
        target,
        true,
        chartGroup('Current Liabilities')
      );
    } else {
      account = chartGroup(target);
    }

    const group = { account, defaultType };
    groups.set(name, group);
    return group;
  }

  async function resolveParent(entry: TallyGroup): Promise<MappedGroup> {
    const group = groups.get(entry.parent);
    if (group) {
      return group;
    }
    if (reservedGroups.has(entry.parent)) {
      return await resolveReserved(entry.parent);
    }
    warnings.push(
      `Unknown parent "${entry.parent || 'Primary'}" for "${
        entry.name
      }"; mapped under "${suspense}"`
    );
    return await resolveReserved(suspense);
  }

  async function importParty(
    name: string,
    ledger: TallyMasters['ledgers'][number],
    role: 'Customer' | 'Supplier'
  ) {
    let partyName = ledger.name;
    for (let index = 1; await fyo.db.exists('Party', partyName); index++) {
      const existing = await fyo.db.get('Party', partyName, [
        'role',
        'defaultAccount',
        'address',
      ]);
      if (
        existing.defaultAccount === name &&
        (existing.role === role || existing.role === 'Both')
      ) {
        counts.Party.skippedExisting++;
        if (existing.address) {
          counts.Address.skippedExisting++;
        }
        return;
      }
      partyName = `${ledger.name} (${source}${index === 1 ? '' : ` ${index}`})`;
    }
    if (partyName !== ledger.name) {
      warnings.push(
        `Party name clash: "${ledger.name}" imported as "${partyName}"`
      );
    }

    let address: string | undefined;
    if (ledger.address.length || ledger.state || ledger.pincode) {
      address = `${partyName} Address`;
      for (let index = 2; await fyo.db.exists('Address', address); index++) {
        address = `${partyName} Address ${index}`;
      }
      warnings.push(
        `Tally address for "${ledger.name}" has no separate city; required missing address fields use "Not provided"`
      );
      await create('Address', {
        name: address,
        addressLine1: ledger.address[0] || 'Not provided',
        addressLine2: ledger.address.slice(1).join('\n') || undefined,
        city: 'Not provided',
        country: 'India',
        state: ledger.state || undefined,
        postalCode: ledger.pincode || undefined,
      });
    }

    const partyFields = fyo.schemaMap.Party?.fields ?? [];
    const gstin = ledger.gstin || undefined;
    await create('Party', {
      name: partyName,
      role,
      defaultAccount: name,
      ...(partyFields.some(({ fieldname }) => fieldname === 'taxId') && {
        taxId: gstin,
      }),
      ...(partyFields.some(({ fieldname }) => fieldname === 'gstin') && {
        gstin,
        gstType: gstin ? 'Registered Regular' : 'Unregistered',
      }),
      email: ledger.email || undefined,
      phone: ledger.phone || undefined,
      address,
    });
  }

  try {
    const sourceGroups = new Set(masters.groups.map(({ name }) => name));
    for (const [name, [target]] of reservedGroups) {
      if (
        name === suspense ||
        name === 'Branch / Divisions' ||
        !accounts.get(target)?.isGroup
      ) {
        if (sourceGroups.has(name)) {
          await resolveReserved(name);
        }
      } else {
        await resolveReserved(name);
        if (sourceGroups.has(name)) {
          counts.Account.skippedExisting++;
        }
      }
    }

    for (const group of sortGroups(
      masters.groups.filter(({ name }) => !reservedGroups.has(name))
    )) {
      const { account, defaultType } = await resolveParent(group);
      groups.set(group.name, {
        account: await mapAccount(group.name, true, account, defaultType),
        defaultType,
      });
    }

    const ledgerParents = new Map<string, MappedGroup>();
    for (const ledger of masters.ledgers) {
      if (ledger.incomeTaxNumber) {
        const warning = 'Unsupported Tally LEDGER field INCOMETAXNUMBER (PAN)';
        if (!warnings.includes(warning)) {
          warnings.push(warning);
        }
      }

      if (ledger.name === profitAndLoss) {
        const equity = accounts.get('Equity');
        const parent =
          equity?.isGroup && equity.rootType === 'Equity'
            ? equity
            : await mapAccount('Equity', true);
        ledgerParents.set(ledger.name, {
          account: parent,
          defaultType: 'Equity',
        });
      } else {
        ledgerParents.set(ledger.name, await resolveParent(ledger));
      }
    }

    for (const ledger of masters.ledgers) {
      const { account, defaultType } = ledgerParents.get(ledger.name)!;
      ledgers.set(
        ledger.name,
        await mapAccount(ledger.name, false, account, defaultType)
      );
    }

    for (const unit of masters.units) {
      await ensure('UOM', unit.name, { isWhole: !(unit.decimalPlaces > 0) });
    }
    for (const group of masters.stockGroups) {
      if (group.parent) {
        warnings.push(
          `Unsupported stock group parent "${group.parent}" for "${group.name}"`
        );
      }
      await ensure('ItemGroup', group.name, {});
    }
    for (const item of masters.stockItems) {
      const unit = item.unit && (await fyo.db.exists('UOM', item.unit));
      const group =
        item.parent && (await fyo.db.exists('ItemGroup', item.parent));
      if (item.unit && !unit) {
        warnings.push(
          `Unknown unit "${item.unit}" for stock item "${item.name}"`
        );
      }
      if (item.parent && !group) {
        warnings.push(
          `Unknown stock group "${item.parent}" for stock item "${item.name}"`
        );
      }
      await ensure('Item', item.name, {
        for: 'Both',
        itemType: 'Product',
        unit: unit ? item.unit : undefined,
        itemGroup: group ? item.parent : undefined,
        hsnCode: item.hsnCode || undefined,
        incomeAccount: 'Sales',
        expenseAccount: 'Cost of Goods Sold',
      });
    }

    for (const ledger of masters.ledgers) {
      const { defaultType } = ledgerParents.get(ledger.name)!;
      if (defaultType === 'Receivable' || defaultType === 'Payable') {
        await importParty(
          ledgers.get(ledger.name)!.name,
          ledger,
          defaultType === 'Receivable' ? 'Customer' : 'Supplier'
        );
      } else if (
        ledger.gstin ||
        ledger.state ||
        ledger.address.length ||
        ledger.pincode ||
        ledger.email ||
        ledger.phone
      ) {
        warnings.push(
          `Unsupported contact or GST details for non-party ledger "${ledger.name}"`
        );
      }
    }

    const rows = openings
      .filter(({ amount }) => !amount.isZero())
      .map(({ ledger, amount }) => ({
        account: ledgers.get(ledger.name)!.name,
        debit: amount.lt(0) ? amount.abs() : zero,
        credit: amount.gt(0) ? amount : zero,
      }));
    const [existing] = rows.length
      ? await fyo.db.getAll('JournalEntry', {
          fields: ['name', 'date', 'submitted', 'cancelled'],
          // A cancelled opening journal is void (for example one whose
          // posting failed and was reversed); a re-import posts afresh.
          filters: {
            entryType: 'Opening Entry',
            referenceNumber: TALLY_OPENING_REFERENCE,
            cancelled: false,
          },
        })
      : [];
    let openingJournalEntry: string | undefined;
    if (existing) {
      counts.JournalEntry.skippedExisting++;
      openingJournalEntry = existing.name as string;
      if (!existing.submitted) {
        warnings.push(
          `Existing Tally opening journal "${openingJournalEntry}" is inactive`
        );
      }
      if (
        DateTime.fromJSDate(existing.date as Date).toISODate() !==
        date.toISODate()
      ) {
        warnings.push(
          `Existing Tally opening journal "${openingJournalEntry}" has a different date`
        );
      }
    } else if (rows.length) {
      if (!difference.isZero()) {
        rows.push({
          account: temporaryOpening,
          debit: difference.gt(0) ? difference : zero,
          credit: difference.lt(0) ? difference.abs() : zero,
        });
      }

      const journal = await create('JournalEntry', {
        entryType: 'Opening Entry',
        date: date.toJSDate(),
        referenceNumber: TALLY_OPENING_REFERENCE,
        accounts: rows,
      });
      await journal.submit();
      openingJournalEntry = journal.name!;
    }
    if (!difference.isZero()) {
      warnings.push(
        `Tally openings differ by ${difference.round(
          2
        )} (credit minus debit); balancing account is "${temporaryOpening}"`
      );
    }

    if (openingJournalEntry) {
      const countField = existing ? 'skippedExisting' : 'created';
      counts.JournalEntryAccount[countField] = await fyo.db.count(
        'JournalEntryAccount',
        {
          fields: ['name'],
          filters: {
            parent: openingJournalEntry,
            parentSchemaName: 'JournalEntry',
          },
        }
      );
      counts.AccountingLedgerEntry[countField] = await fyo.db.count(
        'AccountingLedgerEntry',
        {
          fields: ['name'],
          filters: {
            referenceType: 'JournalEntry',
            referenceName: openingJournalEntry,
          },
        }
      );
    }

    // getLedgerTotals compares ISO strings with an exclusive upper bound.
    // The next day's date sorts before every timestamp on that day.
    const balances = await fyo.db.getLedgerTotals(
      [{ fromDate: '0001-01-01', toDate: date.plus({ days: 1 }).toISODate() }],
      precision
    );
    const balanceByAccount = new Map(balances.map((row) => [row.account, row]));
    const reconciliation = openings.map(({ ledger, amount }) => {
      const account = ledgers.get(ledger.name)!.name;
      const balance = balanceByAccount.get(account);
      const ledra = balance
        ? fyo.pesa(
            unitsToDecimal(
              unitsFromParts(
                balance.creditWhole,
                balance.creditFrac,
                precision
              ) -
                unitsFromParts(
                  balance.debitWhole,
                  balance.debitFrac,
                  precision
                ),
              precision
            )
          )
        : zero;
      return {
        tallyName: ledger.name,
        account,
        tallyOpening: amount.store,
        ledraBalance: ledra.store,
        mismatch: !amount.eq(ledra),
      };
    });

    const ledgerMapping = Object.fromEntries(
      [...ledgers].map(([name, account]) => [name, account.name])
    );
    await saveVoucherMapping(fyo, {
      ledgerMapping,
      voucherTypes: masters.voucherTypes,
    });

    return {
      counts,
      groupMapping: Object.fromEntries(
        [...groups].map(([name, group]) => [name, group.account.name])
      ),
      ledgerMapping,
      voucherTypes: masters.voucherTypes,
      warnings,
      openingDate: date.toISODate(),
      openingJournalEntry,
      openingDifference: difference.store,
      reconciliation,
      stockOpenings: masters.stockItems
        .filter((item) => item.openingQuantity || item.openingValue)
        .map((item) => ({
          name: item.name,
          quantity: item.openingQuantity,
          value: item.openingValue,
        })),
    };
  } catch (error) {
    // Fyo has no transaction spanning document calls through its database demux.
    // The opening journal is submitted last, so a failure before it leaves only
    // drafts and masters, which are removed in reverse dependency order. Posted
    // documents are immutable: a journal that reached submission (even with a
    // partial posting) is cancelled, which reverses whatever ledger entries it
    // wrote, and the accounts it references stay in the books.
    const rollbackErrors: unknown[] = [];
    let posted = false;
    for (const doc of created.filter((d) => d.schemaName === 'JournalEntry')) {
      if (!doc.name) {
        continue;
      }
      try {
        const [row] = await fyo.db.getAll('JournalEntry', {
          fields: ['submitted', 'cancelled'],
          filters: { name: doc.name },
        });
        if (!row?.submitted) {
          continue;
        }
        posted = true;
        if (!row.cancelled) {
          fyo.doc.removeFromCache('JournalEntry', doc.name);
          await (await fyo.doc.getDoc('JournalEntry', doc.name)).cancel();
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    for (const doc of created.reverse()) {
      const { name, schemaName } = doc;
      if (
        !name ||
        (posted && (schemaName === 'Account' || schemaName === 'JournalEntry'))
      ) {
        continue;
      }
      try {
        if (!(await fyo.db.exists(schemaName, name))) {
          continue;
        }
        await fyo.db.delete(schemaName, name);
        fyo.doc.removeFromCache(schemaName, name);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        'Tally import rollback failed'
      );
    }
    throw error;
  }
}
