import type { Fyo } from 'fyo';
import type { Money } from 'pesa';
import { ModelNameEnum } from 'models/types';
import { DateTime } from 'luxon';
import { reservedGroups } from './importMasters';
import { localDay } from 'utils/localDay';

/**
 * Export the books as Tally XML, so a CA who works in TallyPrime can import
 * them (Import > Masters, then Import > Transactions).
 *
 * Ledra keeps customers and suppliers on control accounts (Debtors,
 * Creditors) with a party on each line; Tally keeps one ledger per party
 * under Sundry Debtors / Sundry Creditors. So party lines become party
 * ledgers here, and bill-wise details carry over as bill allocations.
 *
 * Amounts follow Tally: debit is negative with ISDEEMEDPOSITIVE Yes, credit
 * positive with No. Only accounts are exported, not stock items, so
 * invoices go in as accounting vouchers.
 */

export interface TallyExportOptions {
  fromDate: string;
  toDate: string;
}

export interface TallyExportGroup {
  name: string;
  parent: string;
}

export interface TallyExportLedger {
  name: string;
  parent: string;
  /** Tally sign: debit negative. */
  openingBalance: string;
  closingBalance: string;
  isParty: boolean;
  gstin?: string;
  gstType?: string;
  state?: string;
  address?: string[];
  pincode?: string;
  email?: string;
  phone?: string;
  pan?: string;
  /** Bill-wise opening for party ledgers: unpaid bills as at booksFrom. */
  openingBills?: TallyOpeningBill[];
  /** GST ledgers under Duties & Taxes: Central, State or Integrated Tax. */
  gstDutyHead?: string;
}

export interface TallyOpeningBill {
  name: string;
  date: string;
  /** Tally sign: debit negative. */
  amount: string;
}

export interface TallyExportBill {
  name: string;
  billType: 'New Ref' | 'Agst Ref' | 'On Account';
  amount: string;
}

export interface TallyExportLine {
  ledgerName: string;
  /** Tally sign: debit negative. */
  amount: string;
  isPartyLedger: boolean;
  bills: TallyExportBill[];
}

export interface TallyExportVoucher {
  guid: string;
  number: string;
  date: string;
  type: string;
  partyLedgerName: string;
  narration: string;
  lines: TallyExportLine[];
}

export interface TallyExportData {
  companyName: string;
  /** Opening balances are as at this date; vouchers run to booksTo. */
  booksFrom: string;
  booksTo: string;
  groups: TallyExportGroup[];
  ledgers: TallyExportLedger[];
  vouchers: TallyExportVoucher[];
  /** Vouchers left out because they had no ledger lines, and similar. */
  warnings: string[];
}

const PROFIT_AND_LOSS = 'Profit & Loss A/c';

/** Ledra India chart groups, by name, to the Tally group they become. */
const ledraToTally = new Map<string, string>([
  ['Direct Income', 'Sales Accounts'],
  ['Indirect Income', 'Indirect Incomes'],
  ['Loans (Liabilities)', 'Loans (Liability)'],
]);
for (const [tally, [ledra]] of reservedGroups) {
  if (!ledraToTally.has(ledra)) {
    ledraToTally.set(ledra, tally);
  }
}

const rootFallback: Record<string, string> = {
  Asset: 'Current Assets',
  Liability: 'Current Liabilities',
  Equity: 'Capital Account',
  Income: 'Indirect Incomes',
  Expense: 'Indirect Expenses',
};

interface AccountRow {
  name: string;
  parentAccount: string | null;
  isGroup: boolean;
  rootType: string;
  accountType: string | null;
}

interface LedgerRow {
  account: string;
  party: string | null;
  date: string;
  debit: string;
  credit: string;
  referenceType: string;
  referenceName: string;
}

/** Tally's GST duty head for a tax ledger, by its name. */
export function gstDutyHeadOf(name: string): string | undefined {
  if (/\bIGST\b|integrated/i.test(name)) {
    return 'Integrated Tax';
  }
  if (/\bCGST\b|central tax/i.test(name)) {
    return 'Central Tax';
  }
  if (/\b(SGST|UTGST)\b|state tax|union territory tax/i.test(name)) {
    return 'State Tax';
  }
  if (/\bcess\b/i.test(name)) {
    return 'Cess';
  }
  return undefined;
}

function isPartyAccount(account?: AccountRow) {
  return (
    account?.accountType === 'Receivable' || account?.accountType === 'Payable'
  );
}

function isRevenue(account?: AccountRow) {
  return account?.rootType === 'Income' || account?.rootType === 'Expense';
}

/** Tally sign and two decimals: debit (positive in Ledra) is negative. */
function tallyAmount(net: Money): string {
  return net.neg().round(2);
}

export async function getTallyExportData(
  fyo: Fyo,
  { fromDate, toDate }: TallyExportOptions
): Promise<TallyExportData> {
  const zero = fyo.pesa(0);
  const warnings: string[] = [];

  const accounts = (
    (await fyo.db.getAllRaw(ModelNameEnum.Account, {
      fields: ['name', 'parentAccount', 'isGroup', 'rootType', 'accountType'],
      orderBy: 'lft',
      order: 'asc',
    })) as unknown as AccountRow[]
  ).map((row) => ({ ...row, isGroup: !!row.isGroup }));
  const accountMap = new Map(accounts.map((a) => [a.name, a]));

  // Groups: reserved Tally groups where the chart matches, else a Tally
  // group of the same name under the nearest mapped parent.
  const tallyGroupOf = new Map<string, string>();
  const groups: TallyExportGroup[] = [];
  const reservedNames = new Set(
    [...reservedGroups.keys()].map((name) => name.toLowerCase())
  );
  const resolveGroup = (name: string): string => {
    const cached = tallyGroupOf.get(name);
    if (cached) {
      return cached;
    }

    const account = accountMap.get(name)!;
    let tally: string;
    if (reservedNames.has(name.toLowerCase())) {
      tally = [...reservedGroups.keys()].find(
        (reserved) => reserved.toLowerCase() === name.toLowerCase()
      )!;
    } else if (ledraToTally.has(name)) {
      tally = ledraToTally.get(name)!;
    } else if (!account.parentAccount) {
      // A root such as "Application of Funds (Assets)": Tally's primary
      // groups already split the books this way.
      tally = rootFallback[account.rootType] ?? 'Suspense A/c';
    } else {
      const parent = resolveGroup(account.parentAccount);
      tally = name;
      groups.push({ name, parent });
    }

    tallyGroupOf.set(name, tally);
    return tally;
  };
  for (const account of accounts) {
    if (account.isGroup) {
      resolveGroup(account.name);
    }
  }

  // Ledger names: Tally names are unique across groups and ledgers.
  const takenNames = new Set<string>(
    [...reservedNames, ...groups.map((g) => g.name.toLowerCase())].concat(
      PROFIT_AND_LOSS.toLowerCase()
    )
  );
  const accountLedgerName = new Map<string, string>();
  for (const account of accounts) {
    if (account.isGroup) {
      continue;
    }
    let name = account.name;
    if (takenNames.has(name.toLowerCase())) {
      name = `${name} A/c`;
    }
    takenNames.add(name.toLowerCase());
    accountLedgerName.set(account.name, name);
  }

  const partyLedgerName = new Map<string, string>();
  const partyParent = new Map<string, string>();
  const ledgerFor = (row: { account: string; party: string | null }) => {
    const account = accountMap.get(row.account);
    if (row.party && isPartyAccount(account)) {
      let name = partyLedgerName.get(row.party);
      if (!name) {
        name = row.party;
        if (takenNames.has(name.toLowerCase())) {
          name = `${name} (Party)`;
        }
        takenNames.add(name.toLowerCase());
        partyLedgerName.set(row.party, name);
        partyParent.set(
          row.party,
          tallyGroupOf.get(account!.parentAccount ?? '') ??
            (account!.accountType === 'Receivable'
              ? 'Sundry Debtors'
              : 'Sundry Creditors')
        );
      }
      return name;
    }
    return accountLedgerName.get(row.account) ?? row.account;
  };

  const fields = [
    'account',
    'party',
    'date',
    'debit',
    'credit',
    'referenceType',
    'referenceName',
  ];
  const before = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields,
    filters: { reverted: false, date: ['<', fromDate] },
  })) as unknown as LedgerRow[];
  const during = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields,
    filters: {
      reverted: false,
      date: ['>=', fromDate],
    },
    orderBy: ['date', 'created'],
    order: 'asc',
  })) as unknown as LedgerRow[];
  const inPeriod = during.filter((row) => localDay(row.date) <= toDate);

  const net = (row: LedgerRow) =>
    fyo.pesa(row.debit ?? 0).sub(fyo.pesa(row.credit ?? 0));

  // Opening balances: revenue accounts close into Profit & Loss A/c.
  const opening = new Map<string, Money>();
  const movement = new Map<string, Money>();
  for (const row of before) {
    const key = isRevenue(accountMap.get(row.account))
      ? PROFIT_AND_LOSS
      : ledgerFor(row);
    opening.set(key, (opening.get(key) ?? zero).add(net(row)));
  }
  for (const row of inPeriod) {
    const key = ledgerFor(row);
    movement.set(key, (movement.get(key) ?? zero).add(net(row)));
  }

  // Bill-wise openings: the bills still open at fromDate, built the same
  // way as the vouchers' own bill allocations so that Agst Ref lines in the
  // period find their bill in Tally.
  type OpenBills = Map<string, { date: string; amount: Money }>;
  const openingBills = new Map<string, OpenBills>();
  for (const voucher of await getVouchers(fyo, before, ledgerFor, [])) {
    for (const line of voucher.lines) {
      if (!line.isPartyLedger) {
        continue;
      }
      const bills: OpenBills =
        openingBills.get(line.ledgerName) ?? (new Map() as OpenBills);
      openingBills.set(line.ledgerName, bills);
      for (const bill of line.bills) {
        const entry = bills.get(bill.name) ?? {
          date: voucher.date,
          amount: zero,
        };
        if (voucher.date < entry.date) {
          entry.date = voucher.date;
        }
        entry.amount = entry.amount.add(fyo.pesa(bill.amount));
        bills.set(bill.name, entry);
      }
    }
  }
  const dayBefore = DateTime.fromISO(fromDate).minus({ days: 1 }).toISODate()!;
  const billsFor = (name: string): TallyOpeningBill[] => {
    // Bills are in Tally sign; the ledger opening is Ledra sign.
    const open = (opening.get(name) ?? zero).neg();
    const bills: TallyOpeningBill[] = [];
    let total = zero;
    for (const [bill, { date, amount }] of openingBills.get(name) ?? []) {
      if (amount.isZero()) {
        continue;
      }
      bills.push({ name: bill, date, amount: amount.round(2) });
      total = total.add(amount);
    }
    const rest = open.sub(total);
    if (!rest.isZero()) {
      // Party lines without a bill (journals, opening entries).
      bills.push({
        name: 'Opening Balance',
        date: dayBefore,
        amount: rest.round(2),
      });
    }
    return bills;
  };

  // Party masters.
  const partyNames = [...partyLedgerName.keys()];
  const parties = partyNames.length
    ? ((await fyo.db.getAllRaw(ModelNameEnum.Party, {
        // GSTIN, GST type and PAN exist only in the India region.
        fields: [
          'name',
          'email',
          'phone',
          'address',
          'gstin',
          'gstType',
          'pan',
        ].filter((field) => fyo.getField(ModelNameEnum.Party, field)),
        filters: { name: ['in', partyNames] },
      })) as Record<string, string | null>[])
    : [];
  const addressNames = parties
    .map((p) => p.address)
    .filter((name): name is string => !!name);
  const addresses = addressNames.length
    ? ((await fyo.db.getAllRaw(ModelNameEnum.Address, {
        fields: [
          'name',
          'addressLine1',
          'addressLine2',
          'city',
          'state',
          'postalCode',
        ],
        filters: { name: ['in', addressNames] },
      })) as Record<string, string | null>[])
    : [];
  const addressMap = new Map(addresses.map((a) => [a.name, a]));

  const ledgers: TallyExportLedger[] = [];
  const balances = (name: string) => {
    const open = opening.get(name) ?? zero;
    const close = open.add(movement.get(name) ?? zero);
    return {
      openingBalance: tallyAmount(open),
      closingBalance: tallyAmount(close),
    };
  };
  for (const account of accounts) {
    if (account.isGroup) {
      continue;
    }
    const name = accountLedgerName.get(account.name)!;
    if (isPartyAccount(account) && !opening.has(name) && !movement.has(name)) {
      // Debtors and Creditors live on as party ledgers in Tally.
      continue;
    }
    const parent =
      tallyGroupOf.get(account.parentAccount ?? '') ?? 'Suspense A/c';
    ledgers.push({
      name,
      parent,
      isParty: false,
      ...balances(name),
      gstDutyHead:
        parent === 'Duties & Taxes' ? gstDutyHeadOf(account.name) : undefined,
    });
  }
  for (const party of parties) {
    const name = partyLedgerName.get(party.name!)!;
    const address = addressMap.get(party.address ?? '');
    ledgers.push({
      name,
      parent: partyParent.get(party.name!)!,
      isParty: true,
      ...balances(name),
      openingBills: billsFor(name),
      gstin: party.gstin ?? undefined,
      gstType: party.gstType ?? undefined,
      state: address?.state ?? undefined,
      address: [
        address?.addressLine1,
        address?.addressLine2,
        address?.city,
      ].filter((line): line is string => !!line),
      pincode: address?.postalCode ?? undefined,
      email: party.email ?? undefined,
      phone: party.phone ?? undefined,
      pan: party.pan ?? undefined,
    });
  }
  const profitAndLoss = opening.get(PROFIT_AND_LOSS);
  if (profitAndLoss && !profitAndLoss.isZero()) {
    ledgers.push({
      name: PROFIT_AND_LOSS,
      parent: '',
      isParty: false,
      openingBalance: tallyAmount(profitAndLoss),
      closingBalance: tallyAmount(profitAndLoss),
    });
  }

  const vouchers = await getVouchers(fyo, inPeriod, ledgerFor, warnings);
  const companyName =
    (fyo.singles.AccountingSettings?.companyName as string | undefined) ?? '';

  return {
    companyName,
    booksFrom: fromDate,
    booksTo: toDate,
    groups,
    ledgers,
    vouchers,
    warnings,
  };
}

async function getVouchers(
  fyo: Fyo,
  rows: LedgerRow[],
  ledgerFor: (row: { account: string; party: string | null }) => string,
  warnings: string[]
): Promise<TallyExportVoucher[]> {
  const zero = fyo.pesa(0);
  const byVoucher = new Map<string, LedgerRow[]>();
  for (const row of rows) {
    const key = `${row.referenceType}\u0000${row.referenceName}`;
    const list = byVoucher.get(key) ?? [];
    list.push(row);
    byVoucher.set(key, list);
  }

  const details = await getVoucherDetails(fyo, rows);
  const vouchers: TallyExportVoucher[] = [];
  for (const list of byVoucher.values()) {
    const { referenceType, referenceName } = list[0];
    const detail = details.get(`${referenceType}\u0000${referenceName}`);
    const totals = new Map<string, Money>();
    const partyLedgers = new Set<string>();
    for (const row of list) {
      const name = ledgerFor(row);
      if (row.party && name !== ledgerFor({ ...row, party: null })) {
        partyLedgers.add(name);
      }
      totals.set(
        name,
        (totals.get(name) ?? zero).add(
          fyo.pesa(row.debit ?? 0).sub(fyo.pesa(row.credit ?? 0))
        )
      );
    }

    const lines: TallyExportLine[] = [];
    for (const [ledgerName, amount] of totals) {
      if (amount.isZero()) {
        continue;
      }
      const isPartyLedger = partyLedgers.has(ledgerName);
      lines.push({
        ledgerName,
        amount: tallyAmount(amount),
        isPartyLedger,
        bills: isPartyLedger
          ? getBills(fyo, referenceType, referenceName, amount, detail)
          : [],
      });
    }
    if (!lines.length) {
      warnings.push(`${referenceType} ${referenceName}: no ledger lines`);
      continue;
    }

    // Tally lists debits first.
    lines.sort((a, b) => Number(a.amount) - Number(b.amount));
    const partyLedgerName = lines.find((l) => l.isPartyLedger)?.ledgerName;
    const label = fyo.schemaMap[referenceType]?.label ?? referenceType;
    vouchers.push({
      guid: `ledra-${referenceType}-${referenceName}`,
      number: referenceName,
      date: localDay(list[0].date),
      type: getVoucherType(referenceType, detail, partyLedgerName),
      partyLedgerName: partyLedgerName ?? '',
      narration: detail?.narration || `${label} ${referenceName}`,
      lines,
    });
  }

  return vouchers;
}

interface VoucherDetail {
  isReturn?: boolean;
  returnAgainst?: string;
  paymentType?: string;
  entryType?: string;
  narration?: string;
  paidFor?: { referenceName: string; amount: Money }[];
}

async function getVoucherDetails(fyo: Fyo, rows: LedgerRow[]) {
  const details = new Map<string, VoucherDetail>();
  const names = (schema: string) => [
    ...new Set(
      rows.filter((r) => r.referenceType === schema).map((r) => r.referenceName)
    ),
  ];

  for (const schema of [
    ModelNameEnum.SalesInvoice,
    ModelNameEnum.PurchaseInvoice,
  ]) {
    const list = names(schema);
    if (!list.length) {
      continue;
    }
    const docs = (await fyo.db.getAllRaw(schema, {
      // A return is a bill made against another (isReturn is computed).
      fields: ['name', 'returnAgainst'],
      filters: { name: ['in', list] },
    })) as Record<string, string | null>[];
    for (const doc of docs) {
      details.set(`${schema}\u0000${doc.name!}`, {
        isReturn: !!doc.returnAgainst,
        returnAgainst: doc.returnAgainst ?? undefined,
      });
    }
  }

  const payments = names(ModelNameEnum.Payment);
  if (payments.length) {
    const docs = (await fyo.db.getAllRaw(ModelNameEnum.Payment, {
      fields: ['name', 'paymentType', 'referenceId'],
      filters: { name: ['in', payments] },
    })) as Record<string, string | null>[];
    const paidFor = (await fyo.db.getAllRaw(ModelNameEnum.PaymentFor, {
      fields: ['parent', 'referenceName', 'amount'],
      filters: { parent: ['in', payments] },
      orderBy: 'idx',
      order: 'asc',
    })) as Record<string, string | null>[];
    for (const doc of docs) {
      details.set(`${ModelNameEnum.Payment}\u0000${doc.name!}`, {
        paymentType: doc.paymentType ?? undefined,
        narration: doc.referenceId
          ? fyo.t`Payment ${doc.name!}, reference ${doc.referenceId}`
          : undefined,
        paidFor: paidFor
          .filter((row) => row.parent === doc.name && row.referenceName)
          .map((row) => ({
            referenceName: row.referenceName!,
            amount: fyo.pesa(row.amount ?? 0),
          })),
      });
    }
  }

  const journals = names(ModelNameEnum.JournalEntry);
  if (journals.length) {
    const docs = (await fyo.db.getAllRaw(ModelNameEnum.JournalEntry, {
      fields: ['name', 'entryType', 'userRemark'],
      filters: { name: ['in', journals] },
    })) as Record<string, string | null>[];
    for (const doc of docs) {
      details.set(`${ModelNameEnum.JournalEntry}\u0000${doc.name!}`, {
        entryType: doc.entryType ?? undefined,
        narration: doc.userRemark ?? undefined,
      });
    }
  }

  return details;
}

function getVoucherType(
  referenceType: string,
  detail: VoucherDetail | undefined,
  partyLedgerName: string | undefined
): string {
  switch (referenceType) {
    case ModelNameEnum.SalesInvoice:
      return detail?.isReturn ? 'Credit Note' : 'Sales';
    case ModelNameEnum.PurchaseInvoice:
      return detail?.isReturn ? 'Debit Note' : 'Purchase';
    case ModelNameEnum.Payment:
      if (!partyLedgerName) {
        return 'Contra';
      }
      return detail?.paymentType === 'Pay' ? 'Payment' : 'Receipt';
    case ModelNameEnum.JournalEntry:
      if (detail?.entryType === 'Contra Entry') {
        return 'Contra';
      }
      if (
        detail?.entryType === 'Credit Note' ||
        detail?.entryType === 'Debit Note'
      ) {
        return detail.entryType;
      }
      return 'Journal';
    default:
      return 'Journal';
  }
}

/**
 * Bill-wise details for the party line, so outstanding bills match in Tally:
 * an invoice opens a new bill, a return or payment settles named bills, and
 * any part of a payment not set against a bill is On Account.
 */
function getBills(
  fyo: Fyo,
  referenceType: string,
  referenceName: string,
  amount: Money,
  detail: VoucherDetail | undefined
): TallyExportBill[] {
  if (
    referenceType === ModelNameEnum.SalesInvoice ||
    referenceType === ModelNameEnum.PurchaseInvoice
  ) {
    if (detail?.isReturn && detail.returnAgainst) {
      return [
        {
          name: detail.returnAgainst,
          billType: 'Agst Ref',
          amount: tallyAmount(amount),
        },
      ];
    }
    return [
      { name: referenceName, billType: 'New Ref', amount: tallyAmount(amount) },
    ];
  }

  if (referenceType !== ModelNameEnum.Payment || !detail?.paidFor?.length) {
    return [];
  }

  // Allocations carry the line's sign.
  const sign = amount.isNegative() ? -1 : 1;
  const bills: TallyExportBill[] = [];
  let remaining = amount.abs();
  for (const { referenceName: bill, amount: paid } of detail.paidFor) {
    const part = paid.abs().lte(remaining) ? paid.abs() : remaining;
    if (part.isZero()) {
      break;
    }
    bills.push({
      name: bill,
      billType: 'Agst Ref',
      amount: tallyAmount(part.mul(sign)),
    });
    remaining = remaining.sub(part);
  }
  if (!remaining.isZero()) {
    bills.push({
      name: referenceName,
      billType: 'On Account',
      amount: tallyAmount(remaining.mul(sign)),
    });
  }
  return bills;
}

function escapeXml(text: string): string {
  return (
    text
      // Control characters are not allowed in XML 1.0 and stop Tally's import.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  );
}

function tag(name: string, value: string | undefined, indent: string) {
  return value ? `${indent}<${name}>${escapeXml(value)}</${name}>\n` : '';
}

function envelope(reportName: string, data: TallyExportData, body: string) {
  const company = data.companyName;
  const vars =
    (company
      ? `     <SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>\n`
      : '') +
    `     <SVFROMDATE>${tallyDate(data.booksFrom)}</SVFROMDATE>\n` +
    `     <SVTODATE>${tallyDate(data.booksTo)}</SVTODATE>\n`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<ENVELOPE>\n' +
    ' <HEADER>\n  <TALLYREQUEST>Import Data</TALLYREQUEST>\n </HEADER>\n' +
    ' <BODY>\n  <IMPORTDATA>\n' +
    '   <REQUESTDESC>\n' +
    `    <REPORTNAME>${reportName}</REPORTNAME>\n` +
    `    <STATICVARIABLES>\n${vars}    </STATICVARIABLES>\n` +
    '   </REQUESTDESC>\n' +
    '   <REQUESTDATA>\n' +
    body +
    '   </REQUESTDATA>\n' +
    '  </IMPORTDATA>\n </BODY>\n</ENVELOPE>\n'
  );
}

/** Registration type for TallyPrime before Release 3.0 and Tally.ERP 9. */
const gstTypes: Record<string, string> = {
  'Registered Regular': 'Regular',
  'Registered Composition': 'Composition',
  SEZ: 'Regular',
  Overseas: 'Unregistered',
  Unregistered: 'Unregistered',
  Consumer: 'Consumer',
};

/**
 * TallyPrime 3.0 and later keep GST registration and the mailing address in
 * dated lists (LEDGSTREGDETAILS, LEDMAILINGDETAILS) and merged Unregistered
 * and Consumer into one type. Both forms are written; each version reads
 * its own and ignores the other.
 */
const gstTypesPrime3: Record<string, string> = {
  'Registered Regular': 'Regular',
  'Registered Composition': 'Composition',
  SEZ: 'Regular',
  Overseas: 'Unregistered/Consumer',
  Unregistered: 'Unregistered/Consumer',
  Consumer: 'Unregistered/Consumer',
};

/** Ledgers every new Tally company already has: altered, not created. */
const tallyDefaultLedgers = new Map([
  ['cash', 'Cash-in-Hand'],
  [PROFIT_AND_LOSS.toLowerCase(), ''],
]);

function ledgerAction(ledger: TallyExportLedger) {
  const parent = tallyDefaultLedgers.get(ledger.name.toLowerCase());
  return parent !== undefined && parent === ledger.parent ? 'Alter' : 'Create';
}

export function buildTallyMastersXml(data: TallyExportData): string {
  const i = '      ';
  const from = tallyDate(data.booksFrom);
  let body = '';
  for (const group of data.groups) {
    body +=
      '    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n' +
      `     <GROUP NAME="${escapeXml(group.name)}" ACTION="Create">\n` +
      `${i}<NAME.LIST>\n${i} <NAME>${escapeXml(
        group.name
      )}</NAME>\n${i}</NAME.LIST>\n` +
      tag('PARENT', group.parent, i) +
      '     </GROUP>\n' +
      '    </TALLYMESSAGE>\n';
  }

  for (const ledger of data.ledgers) {
    const addressList = (indent: string) =>
      ledger.address?.length
        ? `${indent}<ADDRESS.LIST TYPE="String">\n` +
          ledger.address
            .map((line) => tag('ADDRESS', line, `${indent} `))
            .join('') +
          `${indent}</ADDRESS.LIST>\n`
        : '';
    const address = addressList(i);
    const hasMailing = !!(
      ledger.address?.length ||
      ledger.state ||
      ledger.pincode
    );
    const mailing = hasMailing
      ? `${i}<LEDMAILINGDETAILS.LIST>\n` +
        addressList(`${i} `) +
        `${i} <APPLICABLEFROM>${from}</APPLICABLEFROM>\n` +
        tag('MAILINGNAME', ledger.name, `${i} `) +
        tag('PINCODE', ledger.pincode, `${i} `) +
        tag('STATE', ledger.state, `${i} `) +
        `${i} <COUNTRY>India</COUNTRY>\n` +
        `${i}</LEDMAILINGDETAILS.LIST>\n`
      : '';
    const gstType = ledger.gstType ? gstTypesPrime3[ledger.gstType] : undefined;
    const gstRegistration =
      ledger.isParty && (gstType || ledger.gstin)
        ? `${i}<LEDGSTREGDETAILS.LIST>\n` +
          `${i} <APPLICABLEFROM>${from}</APPLICABLEFROM>\n` +
          tag('GSTREGISTRATIONTYPE', gstType, `${i} `) +
          tag('STATE', ledger.state, `${i} `) +
          tag('PLACEOFSUPPLY', ledger.state, `${i} `) +
          tag('GSTIN', ledger.gstin, `${i} `) +
          `${i}</LEDGSTREGDETAILS.LIST>\n`
        : '';
    const gstDuty = ledger.gstDutyHead
      ? `${i}<TAXTYPE>GST</TAXTYPE>\n` +
        tag('GSTDUTYHEAD', ledger.gstDutyHead, i)
      : '';
    const openingBills = (ledger.openingBills ?? [])
      .map(
        (bill) =>
          `${i}<BILLALLOCATIONS.LIST>\n` +
          `${i} <BILLDATE>${tallyDate(bill.date)}</BILLDATE>\n` +
          tag('NAME', bill.name, `${i} `) +
          `${i} <ISADVANCE>${
            bill.amount.startsWith('-') ? 'No' : 'Yes'
          }</ISADVANCE>\n` +
          `${i} <OPENINGBALANCE>${bill.amount}</OPENINGBALANCE>\n` +
          `${i}</BILLALLOCATIONS.LIST>\n`
      )
      .join('');
    body +=
      '    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n' +
      `     <LEDGER NAME="${escapeXml(ledger.name)}" ACTION="${ledgerAction(
        ledger
      )}">\n` +
      `${i}<NAME.LIST>\n${i} <NAME>${escapeXml(
        ledger.name
      )}</NAME>\n${i}</NAME.LIST>\n` +
      tag('PARENT', ledger.parent, i) +
      tag('ISBILLWISEON', ledger.isParty ? 'Yes' : undefined, i) +
      gstDuty +
      address +
      mailing +
      gstRegistration +
      tag('LEDSTATENAME', ledger.state, i) +
      tag('PINCODE', ledger.pincode, i) +
      tag('EMAIL', ledger.email, i) +
      tag('LEDGERMOBILE', ledger.phone, i) +
      tag('INCOMETAXNUMBER', ledger.pan, i) +
      tag(
        'GSTREGISTRATIONTYPE',
        ledger.gstType ? gstTypes[ledger.gstType] : undefined,
        i
      ) +
      tag('PARTYGSTIN', ledger.gstin, i) +
      `${i}<OPENINGBALANCE>${ledger.openingBalance}</OPENINGBALANCE>\n` +
      `${i}<CLOSINGBALANCE>${ledger.closingBalance}</CLOSINGBALANCE>\n` +
      openingBills +
      '     </LEDGER>\n' +
      '    </TALLYMESSAGE>\n';
  }

  return envelope('All Masters', data, body);
}

function tallyDate(date: string) {
  return DateTime.fromISO(date).toFormat('yyyyMMdd');
}

export function buildTallyVouchersXml(data: TallyExportData): string {
  const i = '      ';
  let body = '';
  for (const voucher of data.vouchers) {
    let lines = '';
    for (const line of voucher.lines) {
      const isDebit = line.amount.startsWith('-');
      lines +=
        `${i}<ALLLEDGERENTRIES.LIST>\n` +
        tag('LEDGERNAME', line.ledgerName, `${i} `) +
        `${i} <ISDEEMEDPOSITIVE>${
          isDebit ? 'Yes' : 'No'
        }</ISDEEMEDPOSITIVE>\n` +
        `${i} <ISPARTYLEDGER>${
          line.isPartyLedger ? 'Yes' : 'No'
        }</ISPARTYLEDGER>\n` +
        `${i} <AMOUNT>${line.amount}</AMOUNT>\n` +
        line.bills
          .map(
            (bill) =>
              `${i} <BILLALLOCATIONS.LIST>\n` +
              tag('NAME', bill.name, `${i}  `) +
              tag('BILLTYPE', bill.billType, `${i}  `) +
              `${i}  <AMOUNT>${bill.amount}</AMOUNT>\n` +
              `${i} </BILLALLOCATIONS.LIST>\n`
          )
          .join('') +
        `${i}</ALLLEDGERENTRIES.LIST>\n`;
    }

    body +=
      '    <TALLYMESSAGE xmlns:UDF="TallyUDF">\n' +
      `     <VOUCHER VCHTYPE="${escapeXml(
        voucher.type
      )}" ACTION="Create" OBJVIEW="Accounting Voucher View">\n` +
      `${i}<DATE>${tallyDate(voucher.date)}</DATE>\n` +
      tag('GUID', voucher.guid, i) +
      tag('VOUCHERTYPENAME', voucher.type, i) +
      tag('VOUCHERNUMBER', voucher.number, i) +
      tag('REFERENCE', voucher.number, i) +
      tag('PARTYLEDGERNAME', voucher.partyLedgerName, i) +
      tag('NARRATION', voucher.narration, i) +
      // Accounting vouchers, not invoices: Sales and Purchase types may be
      // set to open in invoice mode, so the view is stated.
      `${i}<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>\n` +
      `${i}<ISINVOICE>No</ISINVOICE>\n` +
      lines +
      '     </VOUCHER>\n' +
      '    </TALLYMESSAGE>\n';
  }

  return envelope('Vouchers', data, body);
}
