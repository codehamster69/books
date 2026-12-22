/**
 * The "group figures" file: what one company hands over so that it can be
 * combined with others in Group Accounts. It holds monthly debit and credit
 * totals per account, and the same totals again for entries of parties with
 * a GSTIN or PAN, so that dealings between group companies can be found.
 * No vouchers, and amounts are exact decimal strings.
 */
import { Fyo, t } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { getAccountMeta, getMoneyScale } from 'reports/financials';
import { unitsFromParts, unitsToDecimal } from 'utils/exactMoney';

export const GROUP_FILE_FORMAT = 'ledra-group-figures';
export const GROUP_FILE_VERSION = 1;

export const rootTypes = [
  'Asset',
  'Liability',
  'Equity',
  'Income',
  'Expense',
] as const;
export type RootType = typeof rootTypes[number];

/** ['2025-04', debit, credit] */
export type MonthTotal = [string, string, string];

export type GroupAccount = {
  name: string;
  rootType: RootType;
  accountType: string;
  /** Group names from the root down to the parent. */
  path: string[];
  months: MonthTotal[];
};

export type GroupParty = {
  name: string;
  gstin: string;
  pan: string;
  accounts: { account: string; months: MonthTotal[] }[];
};

export type GroupFile = {
  format: typeof GROUP_FILE_FORMAT;
  version: number;
  company: {
    name: string;
    gstin: string;
    pan: string;
    currency: string;
    fiscalYearStart: string;
  };
  exportedAt: string;
  accounts: GroupAccount[];
  parties: GroupParty[];
};

type Totals = Map<string, [bigint, bigint]>;

export async function buildGroupFile(
  fyo: Fyo,
  now: Date = new Date()
): Promise<GroupFile> {
  const scale = getMoneyScale(fyo);
  const rows = await fyo.db.getGroupFigures(scale);
  const meta = await getAccountMeta(fyo);

  const byAccount = new Map<string, Totals>();
  const byParty = new Map<string, Map<string, Totals>>();
  for (const row of rows) {
    const debit = unitsFromParts(row.debitWhole, row.debitFrac, scale);
    const credit = unitsFromParts(row.creditWhole, row.creditFrac, scale);
    addTotal(byAccount, row.account, row.month, debit, credit);

    if (row.dealingWith) {
      const accounts =
        byParty.get(row.dealingWith) ?? new Map<string, Totals>();
      byParty.set(row.dealingWith, accounts);
      addTotal(accounts, row.account, row.month, debit, credit);
    }
  }

  const toMonths = (totals: Totals): MonthTotal[] =>
    [...totals].map(([month, [debit, credit]]) => [
      month,
      unitsToDecimal(debit, scale),
      unitsToDecimal(credit, scale),
    ]);

  const accounts = [...byAccount].map(([name, totals]) => {
    const account = meta.get(name);
    if (!account) {
      throw new Error(
        t`The books have entries in "${name}", which is not in the list of accounts.`
      );
    }

    return {
      name,
      rootType: account.rootType as RootType,
      accountType: account.accountType,
      path: [...account.ancestors].reverse(),
      months: toMonths(totals),
    };
  });

  const ids = new Map<string, { gstin: string; pan: string }>();
  if (byParty.size) {
    const fields = ['name', 'gstin', 'pan'].filter((f) =>
      fyo.schemaMap.Party?.fields.some((field) => field.fieldname === f)
    );
    const parties = (await fyo.db.getAllRaw(ModelNameEnum.Party, {
      fields,
    })) as { name: string; gstin?: string; pan?: string }[];
    for (const party of parties) {
      ids.set(party.name, {
        gstin: cleanId(party.gstin),
        pan: cleanId(party.pan),
      });
    }
  }

  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  const system = await fyo.doc.getDoc(ModelNameEnum.SystemSettings);
  const start = settings.fiscalYearStart as Date | string | undefined;

  return {
    format: GROUP_FILE_FORMAT,
    version: GROUP_FILE_VERSION,
    company: {
      name: (settings.companyName as string | undefined) ?? '',
      gstin: cleanId(settings.gstin),
      pan: cleanId(settings.companyPan),
      currency: (system.currency as string | undefined) ?? '',
      fiscalYearStart: start
        ? DateTime.fromJSDate(new Date(start)).toISODate() ?? ''
        : '',
    },
    exportedAt: now.toISOString(),
    accounts,
    parties: [...byParty].map(([name, accounts]) => ({
      name,
      gstin: ids.get(name)?.gstin ?? '',
      pan: ids.get(name)?.pan ?? '',
      accounts: [...accounts].map(([account, totals]) => ({
        account,
        months: toMonths(totals),
      })),
    })),
  };
}

function addTotal(
  map: Map<string, Totals>,
  account: string,
  month: string,
  debit: bigint,
  credit: bigint
) {
  const months: Totals =
    map.get(account) ?? new Map<string, [bigint, bigint]>();
  map.set(account, months);
  const [d, c] = months.get(month) ?? [0n, 0n];
  months.set(month, [d + debit, c + credit]);
}

function cleanId(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/** Reads a figures file, refusing anything it cannot rely on. */
export function parseGroupFile(text: string): GroupFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(t`This is not a group figures file.`);
  }

  if (!isObject(data) || data.format !== GROUP_FILE_FORMAT) {
    throw new Error(t`This is not a group figures file.`);
  }

  if (data.version !== GROUP_FILE_VERSION) {
    throw new Error(
      t`This file was made by a different version of Ledra. Update Ledra on both computers and save the figures again.`
    );
  }

  const damaged = () =>
    new Error(
      t`This group figures file is damaged or was changed by hand. Save the figures again from that company.`
    );
  const check = (ok: boolean) => {
    if (!ok) {
      throw damaged();
    }
  };
  const isText = (value: unknown): value is string => typeof value === 'string';
  const checkMonths = (months: unknown) => {
    check(Array.isArray(months));
    for (const row of months as unknown[]) {
      check(
        Array.isArray(row) &&
          row.length === 3 &&
          isText(row[0]) &&
          /^\d{4}-(0[1-9]|1[0-2])$/.test(row[0]) &&
          [row[1], row[2]].every((v) => isText(v) && /^-?\d+(\.\d+)?$/.test(v))
      );
    }
  };

  const { company, accounts, parties, exportedAt } = data;
  check(isObject(company) && Array.isArray(accounts));
  check(Array.isArray(parties));
  check(isText(exportedAt) && DateTime.fromISO(String(exportedAt)).isValid);

  const info = company as Record<string, unknown>;
  check(
    ['name', 'gstin', 'pan', 'currency', 'fiscalYearStart'].every((key) =>
      isText(info[key])
    )
  );
  check(!!info.name && !!info.currency);

  const names = new Set<string>();
  for (const account of accounts as unknown[]) {
    check(isObject(account));
    const a = account as Record<string, unknown>;
    check(isText(a.name) && !!a.name && !names.has(a.name));
    check(isText(a.accountType));
    check(rootTypes.includes(a.rootType as RootType));
    check(Array.isArray(a.path) && a.path.every(isText));
    checkMonths(a.months);
    names.add(a.name as string);
  }

  for (const party of parties as unknown[]) {
    check(isObject(party));
    const p = party as Record<string, unknown>;
    check(isText(p.name) && isText(p.gstin) && isText(p.pan));
    check(Array.isArray(p.accounts));
    for (const entry of p.accounts as unknown[]) {
      check(isObject(entry));
      const e = entry as Record<string, unknown>;
      check(isText(e.account) && names.has(e.account));
      checkMonths(e.months);
    }
  }

  return data as GroupFile;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
