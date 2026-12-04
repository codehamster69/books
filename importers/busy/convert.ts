import { DateTime } from 'luxon';
import type {
  TallyGroup,
  TallyLedger,
  TallyMasters,
  TallyStockItem,
  TallyUnit,
} from '../tally/masters';
import type {
  TallyInventoryEntry,
  TallyLedgerEntry,
  TallyVoucher,
} from '../tally/vouchers';

/**
 * Busy keeps a company as Microsoft Access files: `db.bds` holds the company
 * details and each `db1YYYY.bds` holds one financial year (masters, opening
 * balances in Folio1, voucher headers in Tran1 and voucher lines in Tran2).
 * These are the raw table rows that readBusy.ts takes from those files.
 */
export type BusyRow = Record<string, unknown>;

export interface BusyYear {
  /** Source file name, for messages. */
  file: string;
  /** First day of the financial year, from the file name when it has one. */
  yearStart?: string;
  masters: BusyRow[];
  addresses: BusyRow[];
  folio: BusyRow[];
  vouchers: BusyRow[];
  lines: BusyRow[];
  otherInfo: BusyRow[];
}

export interface BusyCompanyData {
  companyName?: string;
  years: BusyYear[];
}

export interface BusyConversion {
  masters: TallyMasters;
  vouchers: TallyVoucher[];
  /** Last day of the latest year, for the closing-balance comparison. */
  toDate: string;
}

const MasterType = {
  Group: 1,
  Ledger: 2,
  ItemGroup: 5,
  Item: 6,
  Unit: 8,
} as const;

const LineType = { Ledger: 1, Item: 2 } as const;

const profitAndLossGroup = 108;
const revenueAccounts = 109;
const purchaseGroup = 122;
const saleGroup = 123;

// Busy's fixed account groups (codes 101 to 129) mapped to the Tally primary
// groups that the Tally master importer already places in the India chart.
const builtInGroups = new Map<number, string>([
  [101, 'Capital Account'],
  [102, 'Current Assets'],
  [103, 'Current Liabilities'],
  [104, 'Fixed Assets'],
  [105, 'Investments'],
  [106, 'Loans (Liability)'],
  [107, 'Misc. Expenses (ASSET)'],
  [110, 'Suspense A/c'],
  [111, 'Cash-in-Hand'],
  [112, 'Bank Accounts'],
  [113, 'Deposits (Asset)'],
  [114, 'Loans & Advances (Asset)'],
  [115, 'Stock-in-Hand'],
  [116, 'Sundry Debtors'],
  [117, 'Sundry Creditors'],
  [118, 'Duties & Taxes'],
  [119, 'Provisions'],
  [120, 'Secured Loans'],
  [121, 'Unsecured Loans'],
  [purchaseGroup, 'Purchase Accounts'],
  [saleGroup, 'Sales Accounts'],
  [124, 'Direct Expenses'],
  [125, 'Indirect Expenses'],
  [126, 'Direct Incomes'],
  [127, 'Indirect Incomes'],
  [128, 'Bank OD A/c'],
  [129, 'Reserves & Surplus'],
]);

// Busy voucher type codes whose meaning is clear from their postings. Any
// other code is classified from its ledger lines. A wrong guess only costs a
// native document: the importer then posts the exact lines as a journal.
const voucherTypes = new Map<number, string>([
  [2, 'Purchase'],
  [9, 'Sales'],
  [10, 'Debit Note'],
  [14, 'Receipt'],
  [16, 'Journal'],
  [17, 'Debit Note'],
  [18, 'Credit Note'],
  [19, 'Payment'],
]);

const dutiesAndTaxes = 118;
const cashOrBank = new Set([111, 112, 128]);

/**
 * Ledra keeps one CGST, SGST and IGST account for input and output tax, and
 * builds invoices on them. Busy companies often split these ("CGST Output",
 * "Input IGST 18%"); importing them into Ledra's accounts lets GST bills
 * become real invoices instead of journals. UTGST is posted as SGST.
 */
function gstAccount(name: string): string | undefined {
  // Cess, reverse charge, and GST TDS/TCS are separate liabilities.
  if (/cess|rcm|reverse|tds|tcs/i.test(name)) return undefined;
  const match = /(?:^|[^a-z])(cgst|sgst|utgst|igst)(?![a-z])/i.exec(name);
  if (!match) return undefined;
  const tax = match[1].toUpperCase();
  return tax === 'UTGST' ? 'SGST' : tax;
}
const revenueGroups = new Set([purchaseGroup, saleGroup, 124, 125, 126, 127]);

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Busy stores amounts as doubles; vouchers are kept to the paisa. */
function amount(value: number): string {
  const fixed = (Math.round(value * 100) / 100).toFixed(2);
  return fixed === '-0.00' ? '0.00' : fixed;
}

function quantity(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function isoDate(value: unknown): string {
  if (value instanceof Date) {
    return DateTime.fromJSDate(value, { zone: 'utc' }).toISODate() ?? '';
  }
  const parsed = DateTime.fromISO(typeof value === 'string' ? value : '', {
    zone: 'utc',
  });
  return parsed.isValid ? parsed.toISODate() ?? '' : '';
}

function financialYearStart(date: string): string {
  const parsed = DateTime.fromISO(date);
  const year = parsed.month < 4 ? parsed.year - 1 : parsed.year;
  return `${year}-04-01`;
}

function groupBy(rows: BusyRow[], key: string) {
  const map = new Map<number, BusyRow[]>();
  for (const row of rows) {
    const id = num(row[key]);
    const list = map.get(id);
    if (list) list.push(row);
    else map.set(id, [row]);
  }
  return map;
}

export function convertBusy(data: BusyCompanyData): BusyConversion {
  const warnings: string[] = [];
  const years = data.years
    .map((year) => {
      const dates = year.vouchers.map((v) => isoDate(v.Date)).filter(Boolean);
      const first = dates.sort()[0];
      const start = year.yearStart ?? (first && financialYearStart(first));
      if (!start) {
        warnings.push(`${year.file} has no vouchers and no year in its name`);
      }
      return { ...year, start: start || '' };
    })
    .filter((year) => year.start)
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!years.length) {
    throw new Error('No Busy financial year data was found');
  }
  for (let i = 1; i < years.length; i++) {
    if (years[i].start === years[i - 1].start) {
      throw new Error(
        `${years[i - 1].file} and ${years[i].file} hold the same financial year`
      );
    }
  }

  // Masters are kept in every year file; the latest file has the newest
  // names, and codes never change between years.
  const masters = new Map<number, BusyRow>();
  const addresses = new Map<number, BusyRow>();
  for (const year of years) {
    for (const row of year.masters) masters.set(num(row.Code), row);
    for (const row of year.addresses) addresses.set(num(row.MasterCode), row);
  }
  const ofType = (type: number) =>
    [...masters.values()].filter((row) => num(row.MasterType) === type);
  const masterName = (code: number) => text(masters.get(code)?.Name);

  function rootGroup(code: number): number {
    const seen = new Set<number>();
    while (!builtInGroups.has(code) && code !== profitAndLossGroup) {
      const row = masters.get(code);
      if (!row || seen.has(code) || code === revenueAccounts) return code;
      seen.add(code);
      code = num(row.ParentGrp);
    }
    return code;
  }

  function groupName(code: number): string {
    return builtInGroups.get(code) ?? masterName(code);
  }

  // Ledger names, with Busy's own Profit & Loss ledger renamed to the name
  // the master importer files under Equity.
  const ledgerNames = new Map<number, string>();
  const profitAndLoss = ofType(MasterType.Ledger).filter(
    (row) => num(row.ParentGrp) === profitAndLossGroup
  );
  const mergedTaxLedgers = new Map<string, string[]>();
  for (const row of ofType(MasterType.Ledger)) {
    const taxAccount =
      rootGroup(num(row.ParentGrp)) === dutiesAndTaxes
        ? gstAccount(text(row.Name))
        : undefined;
    if (taxAccount) {
      const names = mergedTaxLedgers.get(taxAccount) ?? [];
      mergedTaxLedgers.set(taxAccount, [...names, text(row.Name)]);
    }
    ledgerNames.set(
      num(row.Code),
      profitAndLoss.length === 1 && row === profitAndLoss[0]
        ? 'Profit & Loss A/c'
        : taxAccount ?? text(row.Name)
    );
  }
  for (const [account, names] of mergedTaxLedgers) {
    if (names.length > 1 || names[0] !== account) {
      warnings.push(
        `Busy GST ledgers ${names
          .map((name) => `"${name}"`)
          .join(', ')} were imported into Ledra's ${account} account`
      );
    }
  }
  const ledgerName = (code: number) => {
    const name = ledgerNames.get(code);
    if (!name) throw new Error(`Busy voucher line uses unknown ledger ${code}`);
    return name;
  };

  const groups: TallyGroup[] = ofType(MasterType.Group)
    .filter((row) => {
      const code = num(row.Code);
      return !builtInGroups.has(code) && code > 129;
    })
    .map((row) => ({
      name: text(row.Name),
      parent: groupName(num(row.ParentGrp)),
    }));

  // Openings come from the first year only. Later years' openings are Busy's
  // own carry-forward, which the imported vouchers reproduce.
  const [firstYear] = years;
  const openings = new Map(
    firstYear.folio.map((row) => [num(row.MasterCode), row])
  );
  const allLines = years.flatMap((year) => year.lines);
  const movement = new Map<number, number>();
  for (const line of allLines) {
    if (num(line.RecType) !== LineType.Ledger) continue;
    const code = num(line.MasterCode1);
    movement.set(code, (movement.get(code) ?? 0) + num(line.Value1));
  }

  const byName = new Map<string, TallyLedger>();
  for (const row of ofType(MasterType.Ledger)) {
    const code = num(row.Code);
    const opening = num(openings.get(code)?.D1);
    const address = addresses.get(code) ?? {};
    const parentCode = num(row.ParentGrp);
    const name = ledgerNames.get(code)!;
    const closing = opening + (movement.get(code) ?? 0);
    const merged = byName.get(name);
    if (merged) {
      // Busy GST ledgers sharing one Ledra tax account add up.
      merged.openingBalance = amount(Number(merged.openingBalance) + opening);
      merged.closingBalance = amount(Number(merged.closingBalance) + closing);
      continue;
    }
    byName.set(name, {
      name,
      parent:
        parentCode === profitAndLossGroup
          ? ''
          : mergedTaxLedgers.has(name)
          ? 'Duties & Taxes'
          : groupName(parentCode),
      // Busy, like Tally, stores debit balances as negative numbers.
      openingBalance: amount(opening),
      closingBalance: amount(closing),
      gstin: text(address.GSTNo).toUpperCase(),
      state: masterName(num(address.StateCodeLong)),
      address: ['Address1', 'Address2', 'Address3', 'Address4']
        .map((field) => text(address[field]))
        .filter(Boolean),
      pincode: text(address.PINCode),
      email: text(address.Email),
      phone: text(address.Mobile) || text(address.TelNo),
      incomeTaxNumber: text(address.ITPAN),
    });
  }
  const ledgers = [...byName.values()];

  // Busy carries some balances into a new year that no voucher explains,
  // such as a revalued closing stock. Tell the user which ones differ.
  const running = new Map(
    [...openings].map(([code, row]) => [code, num(row.D1)])
  );
  for (let i = 0; i < years.length; i++) {
    for (const line of years[i].lines) {
      if (num(line.RecType) !== LineType.Ledger) continue;
      const code = num(line.MasterCode1);
      running.set(code, (running.get(code) ?? 0) + num(line.Value1));
    }
    const next = years[i + 1];
    if (!next) break;
    const carried = new Map(
      next.folio.map((row) => [num(row.MasterCode), num(row.D1)])
    );
    const differing = [
      ...new Set(
        ofType(MasterType.Ledger)
          .filter((row) => {
            const code = num(row.Code);
            const root = rootGroup(num(row.ParentGrp));
            return (
              !revenueGroups.has(root) &&
              root !== profitAndLossGroup &&
              amount(carried.get(code) ?? 0) !== amount(running.get(code) ?? 0)
            );
          })
          .map((row) => ledgerNames.get(num(row.Code))!)
      ),
    ];
    if (differing.length) {
      warnings.push(
        `Busy opened ${next.start.slice(
          0,
          4
        )} with balances that differ from ` +
          `the previous year's vouchers for ${differing.length} ledger(s) ` +
          `(${differing.slice(0, 5).join(', ')}${
            differing.length > 5 ? ', …' : ''
          }); Ledra keeps the balances the vouchers give`
      );
    }
  }

  const items = ofType(MasterType.Item);
  const unitOf = new Map(items.map((row) => [num(row.Code), num(row.CM1)]));
  const fractionalUnits = new Set<number>();
  for (const line of allLines) {
    if (num(line.RecType) !== LineType.Item) continue;
    if (!Number.isInteger(num(line.Value1))) {
      fractionalUnits.add(num(line.CM2) || unitOf.get(num(line.MasterCode1))!);
    }
  }
  for (const row of items) {
    if (!Number.isInteger(num(openings.get(num(row.Code))?.D1))) {
      fractionalUnits.add(num(row.CM1));
    }
  }
  const units: TallyUnit[] = ofType(MasterType.Unit).map((row) => ({
    name: text(row.Name),
    decimalPlaces: fractionalUnits.has(num(row.Code)) ? 3 : 0,
  }));

  const stockGroups: TallyGroup[] = ofType(MasterType.ItemGroup).map((row) => {
    const parent = masters.get(num(row.ParentGrp));
    return {
      name: text(row.Name),
      parent:
        num(parent?.MasterType) === MasterType.ItemGroup
          ? text(parent?.Name)
          : '',
    };
  });

  const stockItems: TallyStockItem[] = items.map((row) => {
    const opening = openings.get(num(row.Code));
    const parent = masters.get(num(row.ParentGrp));
    const qty = num(opening?.D1);
    const unit = masterName(num(row.CM1));
    return {
      name: text(row.Name),
      parent:
        num(parent?.MasterType) === MasterType.ItemGroup
          ? text(parent?.Name)
          : '',
      unit,
      openingQuantity: qty ? `${quantity(qty)} ${unit}`.trim() : '',
      openingValue: num(opening?.D3) ? amount(-num(opening?.D3)) : '',
      hsnCode: text(row.HSNCode),
    };
  });

  const vouchers: TallyVoucher[] = [];
  let withoutPostings = 0;
  for (const year of years) {
    const lines = groupBy(year.lines, 'VchCode');
    const other = new Map(year.otherInfo.map((row) => [num(row.VchCode), row]));
    for (const header of year.vouchers) {
      const code = num(header.VchCode);
      const voucherLines = (lines.get(code) ?? []).sort(
        (a, b) => num(a.SrNo) - num(b.SrNo)
      );
      const ledgerLines = voucherLines.filter(
        (line) => num(line.RecType) === LineType.Ledger
      );
      // Orders, challans and stock journals post nothing to the books.
      if (!ledgerLines.length) {
        withoutPostings++;
        continue;
      }
      const date = isoDate(header.Date);
      if (!date) {
        throw new Error(`Busy voucher ${code} in ${year.file} has no date`);
      }
      const ledgerEntries: TallyLedgerEntry[] = ledgerLines.map((line) => ({
        ledgerName: ledgerName(num(line.MasterCode1)),
        amount: amount(num(line.Value1)),
        isDeemedPositive: num(line.Value1) < 0,
        billAllocations: [],
      }));
      const tradeLedgers = [
        ...new Set(
          ledgerLines
            .map((line) => num(line.MasterCode1))
            .filter((ledger) => {
              const root = rootGroup(num(masters.get(ledger)?.ParentGrp));
              return root === saleGroup || root === purchaseGroup;
            })
        ),
      ];
      const inventoryEntries: TallyInventoryEntry[] = voucherLines
        .filter((line) => num(line.RecType) === LineType.Item)
        .map((line) => {
          const value = -num(line.Value3);
          const qty = Math.abs(num(line.Value1));
          const unitCode =
            num(line.CM2) || unitOf.get(num(line.MasterCode1)) || 0;
          return {
            stockItemName: masterName(num(line.MasterCode1)),
            amount: amount(value),
            rate: amount(Math.abs(num(line.D2))),
            rateUnit: '',
            quantity: quantity(qty),
            unit: masterName(unitCode),
            actualQuantity: quantity(qty),
            billedQuantity: quantity(qty),
            discount: '0',
            accountingAllocations:
              tradeLedgers.length === 1
                ? [
                    {
                      ledgerName: ledgerName(tradeLedgers[0]),
                      amount: amount(value),
                    },
                  ]
                : [],
          };
        });

      const typeCode = num(header.VchType);
      const baseType =
        voucherTypes.get(typeCode) ??
        classify(ledgerLines, (ledger) =>
          rootGroup(num(masters.get(ledger)?.ParentGrp))
        );
      const party = num(header.MasterCode1);
      const isTrade = ['Sales', 'Purchase', 'Credit Note', 'Debit Note'];
      const info = other.get(code) ?? {};
      vouchers.push({
        number: text(header.VchNo),
        guid: `busy:${year.start}:${code}`,
        date,
        type: `${baseType} (Busy type ${typeCode})`,
        baseType,
        typeRoot: baseType,
        reference: text(info.PurchaseBillNo),
        partyLedgerName:
          isTrade.includes(baseType) && ledgerNames.has(party)
            ? ledgerName(party)
            : '',
        narration:
          [text(info.Narration1), text(info.Narration2)]
            .filter(Boolean)
            .join(' ') ||
          ledgerLines.map((line) => text(line.ShortNar)).find(Boolean) ||
          '',
        isInvoice: inventoryEntries.length > 0,
        isCancelled: false,
        isOptional: false,
        isDeleted: false,
        ledgerEntries,
        inventoryEntries,
      });
    }
  }
  if (withoutPostings) {
    warnings.push(
      `${withoutPostings} Busy voucher(s) without ledger postings (orders, ` +
        `challans or stock journals) were not imported`
    );
  }

  const last = years[years.length - 1];
  const toDate = DateTime.fromISO(last.start)
    .plus({ years: 1 })
    .minus({ days: 1 })
    .toISODate();
  return {
    masters: {
      groups,
      ledgers,
      units,
      stockGroups,
      stockItems,
      companyName: data.companyName,
      booksFrom: firstYear.start,
      warnings,
      source: 'Busy',
    },
    vouchers,
    toDate,
  };
}

/** Contra, Payment, Receipt or Journal, from which side cash or bank is on. */
function classify(lines: BusyRow[], root: (ledger: number) => number) {
  const money = lines.map((line) =>
    cashOrBank.has(root(num(line.MasterCode1)))
  );
  if (money.every(Boolean)) return 'Contra';
  const debitsMoney = lines.some((line, i) => money[i] && num(line.Value1) < 0);
  const creditsMoney = lines.some(
    (line, i) => money[i] && num(line.Value1) > 0
  );
  if (creditsMoney && !debitsMoney) return 'Payment';
  if (debitsMoney && !creditsMoney) return 'Receipt';
  return 'Journal';
}
