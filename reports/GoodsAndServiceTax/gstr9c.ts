/**
 * GSTR-9C, the self-certified reconciliation between the yearly accounts and
 * GSTR-9 (rule 80(3): aggregate turnover above ₹5 crore).
 *
 * Rows, formulas and the JSON follow GSTN's offline tool v2.9 for FY 2024-25
 * onwards (Write_Table5 and its neighbours). The tool has no Part B
 * certificate for these years, and no key for Table 17 (late fee), so Table
 * 17 is kept on screen only.
 *
 * getGstr9cBooks reads the books, computeGstr9c works out every table from
 * them and what the user typed, buildGstr9cJson writes the file.
 */
import type { Fyo } from 'fyo';
import { t } from 'fyo';
import { ModelNameEnum } from 'models/types';
import { isZeroRated } from 'regional/in/gstSupply';
import { customsDutyAccount } from 'regional/in/gstAccounts';
import { getImportIgst } from 'regional/in/itc';
import {
  AccountMeta,
  getAccountMeta,
  getNetBalances,
  isFixedAsset,
  isStock,
} from 'reports/financials';
import { gstPeriodFilter } from './BaseGSTR';
import { GSTR2 } from './GSTR2';
import { getGstr1Data, getGstr1Lines, loadItems } from './gstr1Json';
import {
  getFinancialYear,
  getGstr9Data,
  Gstr9Amounts,
  Gstr9Data,
  sumItc,
} from './gstr9';

export const FILING_LIMIT = 5_00_00_000;

export type Head = 'cgst' | 'sgst' | 'igst' | 'cess';
export const heads: Head[] = ['cgst', 'sgst', 'igst', 'cess'];
export type Taxes = Record<Head, number>;
export type TaxRow = Taxes & { val: number };

export type ReasonTable = '6' | '8' | '10' | '13' | '15';
export const reasonTables: ReasonTable[] = ['6', '8', '10', '13', '15'];

export interface Gstr9cInputs {
  actName: string;
  accountsLeftOut: string[];
  /** Table 14 head chosen for an account, instead of the guessed one */
  expenseHeads: Record<string, string>;
  /** Everything typed, by row key; a blank entry means "not typed" */
  amounts: Record<string, string>;
  /** One reason per line */
  reasons: Record<ReasonTable, string>;
}

export const emptyInputs = (): Gstr9cInputs => ({
  actName: '',
  accountsLeftOut: [],
  expenseHeads: {},
  amounts: {},
  reasons: { '6': '', '8': '', '10': '', '13': '', '15': '' },
});

/** 5B to 5O, with the sign each has in the tool's 5P formula. */
export const adjustments = [
  ['5B', 'unbil_rev_beg', 1],
  ['5C', 'unadj_adv_end', 1],
  ['5D', 'dmd_sup', 1],
  ['5E', 'crd_nts_issued', -1],
  ['5F', 'trd_dis', 1],
  // 5G is April to June 2017: always nil now.
  ['5G', 'turnovr_apr_jun', -1],
  ['5H', 'unbil_rev_end', -1],
  ['5I', 'unadj_adv_beg', -1],
  ['5J', 'crd_note_acc', 1],
  ['5K', 'adj_dta', -1],
  ['5L', 'turnovr_comp', -1],
  ['5M', 'adj_turn_sec', 1],
  ['5N', 'adj_turn_fef', 1],
  ['5O', 'adj_turn_othrsn', 1],
] as const;

/** Table 9 rate rows: the tool's code, rate and reverse charge flag. */
export const table9Rates = [
  ['5', 5, false],
  ['5RC', 5, true],
  ['6', 6, false],
  ['12', 12, false],
  ['12RC', 12, true],
  ['18', 18, false],
  ['18RC', 18, true],
  ['28', 28, false],
  ['28RC', 28, true],
  ['40', 40, false],
  ['40RC', 40, true],
  ['3', 3, false],
  ['0.25', 0.25, false],
  ['0.10', 0.1, false],
] as const;
/** The tool shows this row and adds it to 9P, but leaves it out of the file. */
export const OTHER_RATES = 'Others';

/** Table 11 and Part V rates (the tool writes 0.10% as "0.1" here). */
export const payableRates = [
  '5',
  '6',
  '12',
  '18',
  '28',
  '40',
  '3',
  '0.25',
  '0.1',
] as const;
export const extraHeads = [
  'oth_ecom',
  'inter',
  'late_fee',
  'pen',
  'oth',
] as const;
export const partVRows = [
  ...payableRates,
  'oth_ecom',
  'INP',
  'INT',
  'LAT',
  'PEN',
  'ANO',
  'ERP',
  'OUD',
  'OTH',
] as const;
export const table16Heads = [...heads, 'inter', 'pen'] as const;

export const expenseHeadCodes = [
  'PURCHS',
  'FRTCAR',
  'POFUEL',
  'IMPGDS',
  'RNTEXP',
  'GDSLST',
  'RYLTES',
  'EMPCST',
  'CONCHR',
  'BNKCHR',
  'ENTCHR',
  'STNEXP',
  'RPRMNT',
  'OTRMIS',
  'CAPGDS',
  'ANEXP1',
  'ANEXP2',
] as const;
export type ExpenseHead = typeof expenseHeadCodes[number];

const headByName: [RegExp, ExpenseHead][] = [
  [/freight|carriage|transport|cartage/i, 'FRTCAR'],
  [/power|fuel|electric|diesel|petrol/i, 'POFUEL'],
  [/\brent\b|insurance/i, 'RNTEXP'],
  [/royalt/i, 'RYLTES'],
  [/salar|wage|bonus|employee|staff/i, 'EMPCST'],
  [/conveyance|travel/i, 'CONCHR'],
  [/bank/i, 'BNKCHR'],
  [/entertain/i, 'ENTCHR'],
  [/stationery|printing|postage|courier/i, 'STNEXP'],
  [/repair|maintenance/i, 'RPRMNT'],
  [/destroyed|stolen|written off|free sample|\bgift/i, 'GDSLST'],
];

/** The Table 14 head an account most likely belongs to. */
export function guessExpenseHead(
  account: string,
  meta: AccountMeta | undefined
): ExpenseHead {
  if (isFixedAsset(meta)) {
    return 'CAPGDS';
  }
  const named = headByName.find(([pattern]) => pattern.test(account));
  if (named) {
    return named[1];
  }
  const goods =
    isStock(meta) ||
    meta?.accountType === 'Cost of Goods Sold' ||
    /purchase|stock|cost of goods/i.test(account);
  return goods ? 'PURCHS' : 'OTRMIS';
}

export interface ExpenseAccount {
  account: string;
  guess: ExpenseHead;
  /** Bought from abroad, so it goes to 14D */
  imported: boolean;
  val: number;
  itcAmount: number;
  itcEligible: number;
}

export interface Gstr9cBooks {
  year: number;
  gstr9: Gstr9Data;
  incomeAccounts: { account: string; amount: number }[];
  /** 7C: exports and SEZ supplies without tax, net of credit notes */
  zeroRatedWithoutTax: number;
  /** Table 9 from the invoices, by the tool's code */
  liability: Record<string, TaxRow>;
  /** 12A: GST debited by purchase bills, net of returns */
  itcPerBooks: number;
  expenses: ExpenseAccount[];
  warnings: string[];
}

const round = (value: number) => Math.round(value * 100) / 100 || 0;
const total = (...values: number[]) =>
  values.reduce((sum, value) => round(sum + value), 0);
const emptyRow = (): TaxRow => ({
  val: 0,
  cgst: 0,
  sgst: 0,
  igst: 0,
  cess: 0,
});

function addTax(
  rows: Record<string, TaxRow>,
  rate: number,
  reverse: boolean,
  taxable: number,
  tax: { cgst: number; sgst: number; igst: number }
) {
  const match = table9Rates.find(([, r, rc]) => r === rate && rc === reverse);
  const code = match ? match[0] : OTHER_RATES;
  const row = (rows[code] ??= emptyRow());
  row.val = total(row.val, taxable);
  row.cgst = total(row.cgst, tax.cgst);
  row.sgst = total(row.sgst, tax.sgst);
  row.igst = total(row.igst, tax.igst);
}

export async function getGstr9cBooks(
  fyo: Fyo,
  year: number
): Promise<Gstr9cBooks> {
  const { fromDate, toDate } = getFinancialYear(year);
  const gstr9 = await getGstr9Data(fyo, year);
  const meta = await getAccountMeta(fyo);
  // Whole days of the user's time zone, as the GST returns count them.
  const dateFilter = gstPeriodFilter(fromDate, toDate);
  const [balances] = await getNetBalances(fyo, [
    { fromDate: dateFilter[3], toDate: dateFilter[1] },
  ]);
  const incomeAccounts = [...balances]
    .filter(([name, net]) => meta.get(name)?.rootType === 'Income' && net !== 0)
    .map(([account, net]) => ({ account, amount: round(-net) }))
    .sort((a, b) => a.account.localeCompare(b.account));

  const liability: Record<string, TaxRow> = {};
  let zeroRatedWithoutTax = 0;
  const sales = await getGstr1Data(fyo, fromDate, toDate);
  for (const invoice of sales.invoices) {
    const zeroRated = isZeroRated(invoice.supplyType);
    const withTax = invoice.lines.some((line) => !line.igst.isZero());
    for (const line of invoice.lines) {
      if (zeroRated && !withTax) {
        zeroRatedWithoutTax = total(zeroRatedWithoutTax, line.taxable.float);
      } else if (zeroRated || line.kind === 'taxable') {
        addTax(liability, line.rate, false, line.taxable.float, {
          cgst: line.cgst.float,
          sgst: line.sgst.float,
          igst: line.igst.float,
        });
      }
    }
  }

  const report = new GSTR2(fyo);
  report.fromDate = fromDate;
  report.toDate = toDate;
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null;
  const bills = await report.loadInvoiceDocs();
  const items = await loadItems(
    fyo,
    bills.flatMap((bill) => (bill.items ?? []).map((item) => item.item ?? ''))
  );
  const expenses = new Map<string, ExpenseAccount>();
  for (const bill of bills) {
    const row = report.getGstrRowFromDoc(bill, gstin);
    const reverse = row.reverseCharge === 'Y';
    const abroad =
      report._partyMap.get(bill.party!)?.gstType === 'Overseas' && !reverse;
    const lines = await getGstr1Lines(fyo, bill, items);
    (bill.items ?? []).forEach((item, index) => {
      const line = lines[index];
      if (!line) {
        return;
      }
      const taxes = {
        cgst: line.cgst.float,
        sgst: line.sgst.float,
        igst: line.igst.float,
      };
      if (reverse && line.kind === 'taxable') {
        addTax(liability, line.rate, true, line.taxable.float, taxes);
      }
      const account = String(item.account ?? '');
      const imported = abroad && !line.hsn.startsWith('99');
      const key = `${account}\u0000${String(imported)}`;
      const expense = expenses.get(key) ?? {
        account,
        guess: imported
          ? 'IMPGDS'
          : guessExpenseHead(account, meta.get(account)),
        imported,
        val: 0,
        itcAmount: 0,
        itcEligible: 0,
      };
      const tax = total(taxes.cgst, taxes.sgst, taxes.igst);
      // Credit needs tax charged by a registered supplier, or reverse charge.
      const eligible =
        line.kind === 'taxable' &&
        (!!row.gstin || reverse) &&
        !item.get('blockedCredit');
      expense.val = total(expense.val, line.taxable.float);
      expense.itcAmount = total(expense.itcAmount, tax);
      expense.itcEligible = total(expense.itcEligible, eligible ? tax : 0);
      expenses.set(key, expense);
    });
  }

  // Customs collects the IGST on goods from abroad, not the supplier.
  for (const { igst, blocked } of await getImportIgst(fyo, fromDate, toDate)) {
    let expense = [...expenses.values()].find(({ imported }) => imported);
    if (!expense) {
      const account = customsDutyAccount.name;
      expense = {
        account,
        guess: 'IMPGDS',
        imported: true,
        val: 0,
        itcAmount: 0,
        itcEligible: 0,
      };
      expenses.set(account, expense);
    }
    expense.itcAmount = total(expense.itcAmount, igst.float);
    expense.itcEligible = total(expense.itcEligible, blocked ? 0 : igst.float);
  }

  const gstAccounts = new Set(['CGST', 'SGST', 'IGST']);
  const entries = (await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit', 'referenceType'],
    filters: { date: dateFilter, reverted: false },
  })) as {
    account: string;
    debit: string;
    credit: string;
    referenceType: string;
  }[];
  const net = (e: { debit: string; credit: string }) =>
    fyo.pesa(e.debit || 0).sub(fyo.pesa(e.credit || 0)).float;
  const discountAccount = fyo.singles.AccountingSettings?.discountAccount as
    | string
    | undefined;
  const creditVouchers = new Set<string>([
    ModelNameEnum.PurchaseInvoice,
    ModelNameEnum.BillOfEntry,
    ModelNameEnum.ItcReversal,
  ]);
  let itcPerBooks = 0;
  let salesDiscount = 0;
  for (const entry of entries) {
    if (
      creditVouchers.has(entry.referenceType) &&
      gstAccounts.has(entry.account)
    ) {
      itcPerBooks = total(itcPerBooks, net(entry));
    }
    if (
      entry.referenceType === String(ModelNameEnum.SalesInvoice) &&
      entry.account === discountAccount &&
      meta.get(entry.account)?.rootType !== 'Income'
    ) {
      salesDiscount = total(salesDiscount, net(entry));
    }
  }

  const warnings = [...gstr9.warnings];
  if (salesDiscount) {
    const amount = fyo.format(fyo.pesa(salesDiscount), 'Currency');
    warnings.push(
      t`Discounts of ${amount} on sales are booked in ${discountAccount!}, which is not an income account. If your accounts show sales after discounts, enter the amount as a minus figure in 5O.`
    );
  }
  if (liability[OTHER_RATES]) {
    warnings.push(
      t`Some tax is at a rate that has no row of its own. The portal's tool adds it to 9P but leaves the row out of the file. Check 9R on the portal.`
    );
  }

  return {
    year,
    gstr9,
    incomeAccounts,
    zeroRatedWithoutTax,
    liability,
    itcPerBooks,
    expenses: [...expenses.values()].sort((a, b) =>
      a.account.localeCompare(b.account)
    ),
    warnings,
  };
}

/** A typed amount, or undefined when nothing (or not an amount) was typed. */
export function parseAmount(text: string | undefined): number | undefined {
  const value = (text ?? '').replace(/[,\s]/g, '');
  return /^-?\d{1,13}(\.\d{1,2})?$/.test(value) ? Number(value) : undefined;
}

/** GSTR-9 Table 7J, the net credit claimed: all of Table 6 less Table 7. */
export function getNetItcClaimed(data: Gstr9Data): number {
  const amounts = [
    sumItc(data.itc),
    sumItc(data.itcRcmUnregistered),
    sumItc(data.itcRcmRegistered),
    data.itcImportGoods.ip,
    data.itcImportGoods.cg,
    data.itcImportServices,
    data.itcReclaimed,
  ];
  const sum = (rows: Gstr9Amounts[]) =>
    total(...rows.flatMap((a) => [a.iamt, a.camt, a.samt, a.csamt]));
  return total(sum(amounts), -sum(Object.values(data.itcReversed)));
}

export function computeGstr9c(books: Gstr9cBooks, inputs: Gstr9cInputs) {
  const typed = (key: string) => parseAmount(inputs.amounts[key]);
  const value = (key: string, computed = 0) => typed(key) ?? computed;
  const row = (prefix: string): TaxRow => ({
    val: value(`${prefix}.val`),
    cgst: value(`${prefix}.cgst`),
    sgst: value(`${prefix}.sgst`),
    igst: value(`${prefix}.igst`),
    cess: value(`${prefix}.cess`),
  });
  const { gstr9 } = books;

  const leftOut = new Set(inputs.accountsLeftOut);
  const fromLedger = total(
    ...books.incomeAccounts
      .filter((a) => !leftOut.has(a.account))
      .map((a) => a.amount)
  );
  const computed: Record<string, number> = {
    '5A': fromLedger,
    '5Q': gstr9.totalTurnover,
    '7B': total(gstr9.untaxedTurnover, -books.zeroRatedWithoutTax),
    '7C': books.zeroRatedWithoutTax,
    '7D': 0,
    // Tool v2.9: 4N - 4G - 4G1 (+ 10 - 11); Ledra has no 4G1, 10 or 11.
    '7F': total(gstr9.taxableTurnover.txval, -gstr9.table4.reverseCharge.txval),
    '9Q.cgst': gstr9.taxableTurnover.camt,
    '9Q.sgst': gstr9.taxableTurnover.samt,
    '9Q.igst': gstr9.taxableTurnover.iamt,
    '9Q.cess': 0,
    '12A': books.itcPerBooks,
    '12E': getNetItcClaimed(gstr9),
  };
  computed['14S'] = computed['12E'];
  const own = (key: string) => value(key, computed[key]);

  const table5: Record<string, number> = { '5A': own('5A') };
  for (const [code] of adjustments) {
    table5[code] = code === '5G' ? 0 : value(code);
  }
  table5['5P'] = total(
    table5['5A'],
    ...adjustments.map(([code, , sign]) => sign * table5[code])
  );
  table5['5Q'] = own('5Q');
  table5['5R'] = total(table5['5Q'], -table5['5P']);

  const table7: Record<string, number> = {
    '7A': table5['5P'],
    '7B': own('7B'),
    '7C': own('7C'),
    '7D': own('7D'),
    '7D1': value('7D1'),
  };
  table7['7E'] = total(
    table7['7A'],
    -table7['7B'],
    -table7['7C'],
    -table7['7D'],
    -table7['7D1']
  );
  table7['7F'] = own('7F');
  table7['7G'] = total(table7['7F'], -table7['7E']);

  const rates = [...table9Rates.map(([code]) => code), OTHER_RATES]
    .filter((code) => books.liability[code])
    .map((code) => ({ code, ...books.liability[code] }));
  const extras = Object.fromEntries(
    extraHeads.map((code) => [code, row(`9.${code}`)])
  ) as Record<typeof extraHeads[number], TaxRow>;
  const perHead = (get: (head: Head) => number) =>
    Object.fromEntries(heads.map((head) => [head, get(head)])) as Taxes;
  const payable = perHead((head) =>
    total(
      ...rates.map((r) => r[head]),
      ...extraHeads.map((code) => extras[code][head])
    )
  );
  for (const head of heads) {
    // Besides tax, Table 9 of GSTR-9 holds interest, late fee and penalty.
    computed[`9Q.${head}`] = total(
      computed[`9Q.${head}`],
      value(`9Q.more.${head}`)
    );
  }
  const paid = perHead((head) => own(`9Q.${head}`));
  const table9 = {
    rates,
    extras,
    payable,
    paid,
    difference: perHead((head) => total(paid[head], -payable[head])),
  };

  const table11 = {
    rates: payableRates
      .map((code) => ({ code, ...row(`11.${code}`) }))
      .filter(hasValue),
    extras: extraHeads
      .map((code) => ({ code, ...row(`11.${code}`) }))
      .filter(hasValue),
  };

  const table12: Record<string, number> = {
    '12A': own('12A'),
    '12B': value('12B'),
    '12C': value('12C'),
  };
  table12['12D'] = total(table12['12A'], table12['12B'], -table12['12C']);
  table12['12E'] = own('12E');
  table12['12F'] = total(table12['12E'], -table12['12D']);

  const table14Rows = expenseHeadCodes
    .map((code) => {
      const accounts = books.expenses.filter(
        (e) =>
          (e.imported ? e.guess : inputs.expenseHeads[e.account] || e.guess) ===
          code
      );
      return {
        code,
        accounts: accounts.map((a) => a.account),
        val: total(...accounts.map((a) => a.val)),
        itcAmount: total(...accounts.map((a) => a.itcAmount)),
        itcEligible: total(...accounts.map((a) => a.itcEligible)),
      };
    })
    .filter((r) => r.val || r.itcAmount || r.itcEligible);
  const eligible = total(...table14Rows.map((r) => r.itcEligible));
  const claimed = own('14S');
  const table14 = {
    rows: table14Rows,
    '14R': eligible,
    '14S': claimed,
    '14T': total(claimed, -eligible),
  };

  const table16 = Object.fromEntries(
    table16Heads.map((head) => [head, value(`16.${head}`)])
  ) as Record<typeof table16Heads[number], number>;
  const partV = partVRows
    .map((code) => ({ code, ...row(`V.${code}`) }))
    .filter(hasValue);

  return {
    computed,
    table5,
    table7,
    table9,
    table11,
    table12,
    table14,
    table16,
    partV,
    mustFile: table5['5Q'] > FILING_LIMIT,
  };
}

export type Gstr9cData = ReturnType<typeof computeGstr9c> & {
  books: Gstr9cBooks;
};

function hasValue(r: TaxRow) {
  return !!(r.val || r.cgst || r.sgst || r.igst || r.cess);
}

export async function getGstr9cData(
  fyo: Fyo,
  year: number,
  inputs: Gstr9cInputs
): Promise<Gstr9cData> {
  const books = await getGstr9cBooks(fyo, year);
  return { books, ...computeGstr9c(books, inputs) };
}

const reasonLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** What the portal's tool would refuse, in words; empty when fine. */
export function getInputErrors(inputs: Gstr9cInputs): string[] {
  const errors: string[] = [];
  for (const [key, text] of Object.entries(inputs.amounts)) {
    if (text.trim() && parseAmount(text) === undefined) {
      errors.push(
        t`"${text}" in row ${key} is not an amount with at most 2 decimals.`
      );
    }
  }
  for (const table of reasonTables) {
    for (const line of reasonLines(inputs.reasons[table])) {
      if (
        line.length > 1000 ||
        !/^[A-Za-z0-9 ()',.+\-_&/=@?[\]]*$/.test(line)
      ) {
        errors.push(
          t`Table ${table}: a reason can be up to 1000 characters, using letters, numbers, spaces and ( ) , ' . + - _ & / = @ ? [ ] only.`
        );
        break;
      }
    }
  }
  if (inputs.actName.trim().length > 30) {
    errors.push(t`The name of the Act can be up to 30 characters.`);
  }
  return errors;
}

const taxes = ({ cgst, sgst, igst, cess }: Taxes) => ({
  cgst,
  sgst,
  igst,
  cess,
});

/** The file the tool's Export_JSON writes for FY 2024-25 onwards. */
export function buildGstr9cJson(
  data: Gstr9cData,
  inputs: Gstr9cInputs,
  gstin: string
): string {
  const { table5, table7, table9, table11, table12, table14 } = data;
  const reasons = (table: ReasonTable) => {
    const lines = reasonLines(inputs.reasons[table]);
    return lines.length
      ? {
          [`table${table}`]: {
            rsn: lines.map((desc, i) => ({ number: `RSN${i + 1}`, desc })),
          },
        }
      : {};
  };
  const keyed = (rows: (TaxRow & { code: string })[]) =>
    Object.fromEntries(rows.map((r) => [r.code, taxes(r)]));

  const rates9 = table9.rates
    .filter((r) => r.code !== OTHER_RATES)
    .map((r) => ({ tax_val: r.val, ...taxes(r), desc: r.code }));
  const extras9 = extraHeads
    .map((code) => ({ code, ...table9.extras[code] }))
    .filter(hasValue);
  const hasTable11 = table11.rates.length || table11.extras.length;
  const hasTable16 = table16Heads.some((head) => data.table16[head]);
  const { cgst, sgst, igst, cess, inter, pen } = data.table16;

  return JSON.stringify({
    gstr9cdata: {
      audited_data: {
        gstin,
        fp: `03${data.books.year + 1}`,
        act_name: inputs.actName.trim(),
        table5: {
          turnovr: table5['5A'],
          ...Object.fromEntries(
            adjustments.map(([code, key]) => [key, table5[code]])
          ),
          annul_turn_adj: table5['5P'],
          annul_turn_decl: table5['5Q'],
          unrec_turnovr: table5['5R'],
        },
        ...reasons('6'),
        table7: {
          annul_turn_adj: table7['7A'],
          othr_turnovr: table7['7B'],
          zero_sup: table7['7C'],
          rev_sup: table7['7D'],
          rev_sup_ecom: table7['7D1'],
          tax_turn_adj: table7['7E'],
          tax_turn_annul: table7['7F'],
          unrec_tax_turn: table7['7G'],
        },
        ...reasons('8'),
        table9: {
          ...(rates9.length ? { rate: rates9 } : {}),
          ...keyed(extras9),
          tot_amt_payable: taxes(table9.payable),
          tot_amt_paid: taxes(table9.paid),
          unrec_amt: taxes(table9.difference),
        },
        ...reasons('10'),
        ...(hasTable11
          ? {
              table11: {
                rate: table11.rates.map((r) => ({
                  tax_val: r.val,
                  ...taxes(r),
                  desc: r.code,
                })),
                ...keyed(table11.extras),
              },
            }
          : {}),
        table12: {
          itc_avail: table12['12A'],
          itc_book_earl: table12['12B'],
          itc_book_curr: table12['12C'],
          itc_avail_audited: table12['12D'],
          itc_claim: table12['12E'],
          unrec_itc: table12['12F'],
        },
        ...reasons('13'),
        table14: {
          ...(table14.rows.length
            ? {
                items: table14.rows.map((r) => ({
                  val: r.val,
                  itc_amt: r.itcAmount,
                  itc_avail: r.itcEligible,
                  desc: r.code,
                })),
              }
            : {}),
          tot_elig_itc: { itc_avail: table14['14R'] },
          itc_claim: { itc_avail: table14['14S'] },
          unrec_itc: { itc_avail: table14['14T'] },
        },
        ...reasons('15'),
        ...(hasTable16
          ? { table16: { cgst, sgst, igst, cess, inter, pen } }
          : {}),
        add_liab: data.partV.length
          ? {
              tax_pay: data.partV.map((r) => ({
                ...(r.code === 'oth_ecom' ? {} : { val: r.val }),
                igst: r.igst,
                cgst: r.cgst,
                sgst: r.sgst,
                cess: r.cess,
                desc: r.code,
              })),
            }
          : {},
      },
    },
  });
}

const parse = <T>(text: unknown, fallback: T): T => {
  try {
    return text ? (JSON.parse(text as string) as T) : fallback;
  } catch {
    return fallback;
  }
};

export async function loadGstr9cInputs(
  fyo: Fyo,
  year: number
): Promise<Gstr9cInputs> {
  const inputs = emptyInputs();
  const name = String(year);
  if (!(await fyo.db.exists(ModelNameEnum.Gstr9cStatement, name))) {
    return inputs;
  }
  const doc = await fyo.doc.getDoc(ModelNameEnum.Gstr9cStatement, name);
  inputs.actName = (doc.actName as string) ?? '';
  inputs.accountsLeftOut = parse(doc.accountsLeftOut, []);
  inputs.expenseHeads = parse(doc.expenseHeads, {});
  inputs.amounts = parse(doc.amounts, {});
  for (const table of reasonTables) {
    inputs.reasons[table] = (doc[`reasons${table}`] as string) ?? '';
  }
  return inputs;
}

export async function saveGstr9cInputs(
  fyo: Fyo,
  year: number,
  inputs: Gstr9cInputs
) {
  const name = String(year);
  const schema = ModelNameEnum.Gstr9cStatement;
  const doc = (await fyo.db.exists(schema, name))
    ? await fyo.doc.getDoc(schema, name)
    : fyo.doc.getNewDoc(schema, { name });
  await doc.set({
    actName: inputs.actName,
    accountsLeftOut: JSON.stringify(inputs.accountsLeftOut),
    expenseHeads: JSON.stringify(inputs.expenseHeads),
    amounts: JSON.stringify(
      Object.fromEntries(
        Object.entries(inputs.amounts).filter(([, text]) => text.trim())
      )
    ),
    ...Object.fromEntries(
      reasonTables.map((table) => [`reasons${table}`, inputs.reasons[table]])
    ),
  });
  await doc.sync();
}
