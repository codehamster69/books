import { Fyo, t } from 'fyo';
import { ValidationError } from 'fyo/utils/errors';
import { DateTime } from 'luxon';
import { AccountRootTypeEnum } from 'models/baseModels/Account/types';
import { ModelNameEnum } from 'models/types';
import {
  getIncomeTaxRules,
  getLwfShortfall,
  getMonthDates,
  getPfCharges,
  Membership,
  payrollRules,
} from 'regional/in/payroll-rules';
import type { QueryFilter } from 'utils/db/types';
import type {
  Advance,
  ComponentInfo,
  Declaration,
  EmployeeInfo,
  PastPay,
  PaySettings,
} from './calculate';
import type { PayrollSettings } from './PayrollSettings';

type Row = Record<string, unknown>;

export const toNumber = (value: unknown) => Number(value ?? 0) || 0;
const toText = (value: unknown) => String(value ?? '');

/** The calendar day of a Date, or of a stored date. */
export function toDay(value: unknown): string {
  return value instanceof Date
    ? DateTime.fromJSDate(value).toISODate()
    : toText(value).slice(0, 10);
}

export async function getRows(
  fyo: Fyo,
  schemaName: string,
  fields: string[],
  filters: QueryFilter = {},
  orderBy = 'name'
): Promise<Row[]> {
  return (await fyo.db.getAllRaw(schemaName, {
    fields,
    filters,
    orderBy,
    order: 'asc',
  })) as Row[];
}

/** 'December 2026' for '2026-12' */
export function getMonthLabel(month: string): string {
  const date = DateTime.fromISO(`${month}-01`);
  return date.isValid ? date.toFormat('LLLL yyyy') : month;
}

export function getMonthOptions(): { value: string; label: string }[] {
  const now = DateTime.now().startOf('month');
  return Array.from({ length: 26 }, (_, i) => {
    const month = now.plus({ months: 1 - i }).toFormat('yyyy-MM');
    return { value: month, label: getMonthLabel(month) };
  });
}

export function checkMonth(month: unknown): string {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new ValidationError(t`Choose a month from the list.`);
  }
  return month;
}

/** '2026-27' for 2026 */
export function getTaxYearLabel(taxYear: number): string {
  return `${taxYear}-${String((taxYear + 1) % 100).padStart(2, '0')}`;
}

/** April to March of a tax year, as months. */
export function getTaxYearMonths(taxYear: number): [string, string] {
  return [`${taxYear}-04`, `${taxYear + 1}-03`];
}

export function getPaySettings(fyo: Fyo): PaySettings {
  const settings = fyo.singles.PayrollSettings as PayrollSettings | undefined;
  return {
    hasPf: !!settings?.hasPf,
    pfRate: settings?.hasLowerPfRate
      ? payrollRules.pf.lowerRate
      : payrollRules.pf.rate,
    hasEsi: !!settings?.hasEsi,
    deductPt: settings?.deductPt !== false,
    hasLwf: !!settings?.hasLwf,
    hasShopFund: !!settings?.hasShopFund,
    dayBasis: settings?.dayBasis ?? 'Calendar',
    hoursPerDay: settings?.hoursPerDay || 8,
  };
}

export async function getComponents(
  fyo: Fyo
): Promise<Map<string, ComponentInfo>> {
  const rows = await getRows(fyo, ModelNameEnum.SalaryComponent, [
    'name',
    'type',
    'wageKind',
    'taxTreatment',
    'dependsOnDays',
  ]);
  return new Map(
    rows.map((row) => [
      toText(row.name),
      {
        type: row.type as ComponentInfo['type'],
        wageKind: (row.wageKind ?? 'Wages') as ComponentInfo['wageKind'],
        taxTreatment: (row.taxTreatment ??
          'Taxable') as ComponentInfo['taxTreatment'],
        dependsOnDays: !!row.dependsOnDays,
      },
    ])
  );
}

export async function getEmployees(fyo: Fyo): Promise<EmployeeInfo[]> {
  const settings = fyo.singles.PayrollSettings as PayrollSettings | undefined;
  const rows = await getRows(fyo, ModelNameEnum.Employee, [
    'name',
    'gender',
    'dateOfBirth',
    'dateOfJoining',
    'dateOfLeaving',
    'pan',
    'uan',
    'salaryType',
    'pfMember',
    'pensionMember',
    'pfOnFullWages',
    'voluntaryPf',
    'esiMember',
    'hasDisability',
    'workState',
    'noProfessionalTax',
  ]);
  const salary = new Map<string, EmployeeInfo['salary']>();
  for (const item of await getRows(
    fyo,
    ModelNameEnum.EmployeeSalaryItem,
    ['parent', 'component', 'amount'],
    {},
    'idx'
  )) {
    const parent = toText(item.parent);
    const list = salary.get(parent) ?? [];
    list.push({
      component: toText(item.component),
      amount: toNumber(item.amount),
    });
    salary.set(parent, list);
  }
  return rows.map((row) => ({
    name: toText(row.name),
    gender: toText(row.gender),
    dateOfBirth: toDay(row.dateOfBirth),
    dateOfJoining: toDay(row.dateOfJoining),
    dateOfLeaving: toDay(row.dateOfLeaving),
    pan: toText(row.pan),
    uan: toText(row.uan),
    isDaily: row.salaryType === 'Daily',
    salary: salary.get(toText(row.name)) ?? [],
    pfMember: (row.pfMember ?? 'Automatic') as Membership,
    pensionMember: (row.pensionMember ?? 'Automatic') as Membership,
    pfOnFullWages: !!row.pfOnFullWages,
    voluntaryPf: toNumber(row.voluntaryPf),
    esiMember: (row.esiMember ?? 'Automatic') as Membership,
    hasDisability: !!row.hasDisability,
    state: toText(row.workState) || (settings?.state ?? ''),
    noProfessionalTax: !!row.noProfessionalTax,
  }));
}

/** An employee's figures in a posted pay run. */
export interface PostedPay {
  payRun: string;
  month: string;
  date: string;
  employee: string;
  absentDays: number;
  paidDays: number;
  paidLeave: number;
  overtimeHours: number;
  gross: number;
  deductions: number;
  net: number;
  pf: number;
  esi: number;
  professionalTax: number;
  lwf: number;
  tds: number;
  advance: number;
  otherDeductions: number;
  pfEmployer: number;
  pfPension: number;
  esiEmployer: number;
  lwfEmployer: number;
  fullWages: number;
  wages: number;
  epfWages: number;
  epsWages: number;
  edliWages: number;
  esiWages: number;
  taxable: number;
}

const payNumbers = [
  'absentDays',
  'paidDays',
  'paidLeave',
  'overtimeHours',
  'gross',
  'deductions',
  'net',
  'pf',
  'esi',
  'professionalTax',
  'lwf',
  'tds',
  'advance',
  'otherDeductions',
  'pfEmployer',
  'pfPension',
  'esiEmployer',
  'lwfEmployer',
  'fullWages',
  'wages',
  'epfWages',
  'epsWages',
  'edliWages',
  'esiWages',
  'taxable',
] as const;

export interface PostedRun {
  name: string;
  month: string;
  date: string;
  pfCharges: number;
  lwfCharges: number;
}

/** Posted pay runs from one month to another, both included. */
export async function getPostedRuns(
  fyo: Fyo,
  fromMonth?: string,
  toMonth?: string,
  exceptRun?: string
): Promise<PostedRun[]> {
  const rows = await getRows(
    fyo,
    ModelNameEnum.PayRun,
    ['name', 'month', 'date', 'pfCharges', 'lwfCharges'],
    { submitted: true, cancelled: false },
    'month'
  );
  return rows
    .map((row) => ({
      name: toText(row.name),
      month: toText(row.month),
      date: toDay(row.date),
      pfCharges: toNumber(row.pfCharges),
      lwfCharges: toNumber(row.lwfCharges),
    }))
    .filter(
      (run) =>
        run.name !== exceptRun &&
        (!fromMonth || run.month >= fromMonth) &&
        (!toMonth || run.month <= toMonth)
    );
}

export async function getPostedPay(
  fyo: Fyo,
  runs: PostedRun[]
): Promise<PostedPay[]> {
  if (!runs.length) {
    return [];
  }
  const byName = new Map(runs.map((run) => [run.name, run]));
  const rows = await getRows(
    fyo,
    ModelNameEnum.PayRunEmployee,
    ['parent', 'employee', ...payNumbers],
    { parent: ['in', [...byName.keys()]] },
    'idx'
  );
  return rows
    .map((row) => {
      const { name: payRun, month, date } = byName.get(toText(row.parent))!;
      const numbers = Object.fromEntries(
        payNumbers.map((key) => [key, toNumber(row[key])])
      ) as Record<typeof payNumbers[number], number>;
      return {
        payRun,
        month,
        date,
        employee: toText(row.employee),
        ...numbers,
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

export interface PostedLine {
  payRun: string;
  employee: string;
  component: string;
  type: string;
  taxTreatment: string;
  amount: number;
}

export async function getPostedLines(
  fyo: Fyo,
  runs: { name: string }[]
): Promise<PostedLine[]> {
  if (!runs.length) {
    return [];
  }
  const rows = await getRows(
    fyo,
    ModelNameEnum.PayRunLine,
    ['parent', 'employee', 'component', 'type', 'taxTreatment', 'amount'],
    { parent: ['in', runs.map((run) => run.name)] },
    'idx'
  );
  return rows.map((row) => ({
    payRun: toText(row.parent),
    employee: toText(row.employee),
    component: toText(row.component),
    type: toText(row.type),
    taxTreatment: toText(row.taxTreatment),
    amount: toNumber(row.amount),
  }));
}

/** Every posted month of each employee, for limits, tax and coverage. */
export async function getPastPay(
  fyo: Fyo,
  exceptRun?: string
): Promise<Map<string, PastPay[]>> {
  const runs = await getPostedRuns(fyo, undefined, undefined, exceptRun);
  const treated = new Map<string, number>();
  for (const line of await getPostedLines(fyo, runs)) {
    if (line.type === 'Earning') {
      const key = [line.payRun, line.employee, line.taxTreatment].join('\n');
      treated.set(key, (treated.get(key) ?? 0) + line.amount);
    }
  }
  const past = new Map<string, PastPay[]>();
  for (const pay of await getPostedPay(fyo, runs)) {
    const total = (treatment: string) =>
      treated.get([pay.payRun, pay.employee, treatment].join('\n')) ?? 0;
    const list = past.get(pay.employee) ?? [];
    list.push({ ...pay, basic: total('Basic'), hra: total('HRA') });
    past.set(pay.employee, list);
  }
  return past;
}

/** What each employee still has to pay back, by advance, oldest first. */
export async function getAdvances(
  fyo: Fyo,
  month: string,
  exceptRun?: string
): Promise<Map<string, Advance[]>> {
  const recovered = new Map<string, number>();
  const runs = await getPostedRuns(fyo, undefined, undefined, exceptRun);
  for (const pay of await getPostedPay(fyo, runs)) {
    recovered.set(
      pay.employee,
      (recovered.get(pay.employee) ?? 0) + pay.advance
    );
  }
  const { end } = getMonthDates(month);
  const advances = new Map<string, Advance[]>();
  for (const row of await getRows(
    fyo,
    ModelNameEnum.EmployeeAdvance,
    ['employee', 'date', 'amount', 'monthlyRecovery', 'recoverFrom'],
    { submitted: true, cancelled: false },
    'date'
  )) {
    const employee = toText(row.employee);
    const amount = toNumber(row.amount);
    const paidBack = Math.min(amount, recovered.get(employee) ?? 0);
    recovered.set(employee, (recovered.get(employee) ?? 0) - paidBack);
    const balance = amount - paidBack;
    if (
      balance > 0 &&
      toDay(row.date) <= end &&
      toText(row.recoverFrom) <= month
    ) {
      const list = advances.get(employee) ?? [];
      list.push({ balance, monthlyRecovery: toNumber(row.monthlyRecovery) });
      advances.set(employee, list);
    }
  }
  return advances;
}

export async function getDeclarations(
  fyo: Fyo,
  taxYear: number
): Promise<Map<string, Declaration>> {
  const amounts = [
    'earlierSalary',
    'earlierTax',
    'otherIncome',
    'rentPaid',
    'savings',
    'healthInsurance',
    'homeLoanInterest',
    'otherDeductions',
  ] as const;
  const rows = await getRows(
    fyo,
    ModelNameEnum.TaxDeclaration,
    ['employee', 'regime', 'metro', 'hasFixedTds', 'fixedTds', ...amounts],
    { taxYear: getTaxYearLabel(taxYear) }
  );
  return new Map(
    rows.map((row) => [
      toText(row.employee),
      {
        ...(Object.fromEntries(
          amounts.map((key) => [key, toNumber(row[key])])
        ) as Record<typeof amounts[number], number>),
        regime: row.regime === 'Old' ? 'Old' : 'New',
        metro: !!row.metro,
        fixedTds: row.hasFixedTds ? toNumber(row.fixedTds) : null,
      },
    ])
  );
}

/** Tax years a declaration can be made for: rules exist from 2026-27. */
export function getTaxYearOptions(): { value: string; label: string }[] {
  const { taxYear } = getMonthDates(DateTime.now().toFormat('yyyy-MM'));
  return [taxYear + 1, taxYear, taxYear - 1]
    .filter((year) => getIncomeTaxRules(year).fromYear <= year)
    .map((year) => getTaxYearLabel(year))
    .map((label) => ({ value: label, label }));
}

/** EDLI and admin charges of a month not yet booked by another pay run. */
export async function getPfChargesDue(
  fyo: Fyo,
  month: string,
  pay: { epfWages: number; edliWages: number }[],
  exceptRun?: string
): Promise<number> {
  const runs = await getPostedRuns(fyo, month, month, exceptRun);
  const all = [...pay, ...(await getPostedPay(fyo, runs))];
  const { edli, admin } = getPfCharges({
    epfWages: all.reduce((total, row) => total + row.epfWages, 0),
    edliWages: all.reduce((total, row) => total + row.edliWages, 0),
  });
  const booked = runs.reduce((total, run) => total + run.pfCharges, 0);
  return Math.max(0, edli + admin - booked);
}

/**
 * What the employer adds to reach the least a state's labour welfare fund
 * accepts, besides what other pay runs of the month have booked.
 */
export async function getLwfChargesDue(
  fyo: Fyo,
  month: string,
  pay: { employee: string; lwfEmployer: number }[],
  states: Map<string, string>,
  exceptRun?: string
): Promise<number> {
  const runs = await getPostedRuns(fyo, month, month, exceptRun);
  const totals = new Map<string, number>();
  for (const row of [...pay, ...(await getPostedPay(fyo, runs))]) {
    const state = states.get(row.employee) ?? '';
    totals.set(state, (totals.get(state) ?? 0) + row.lwfEmployer);
  }
  const due = [...totals].reduce(
    (total, [state, paid]) => total + getLwfShortfall(month, state, paid),
    0
  );
  const booked = runs.reduce((total, run) => total + run.lwfCharges, 0);
  return Math.max(0, due - booked);
}

// ---------- what the business owes the government ----------

export const duesKinds = ['PF', 'ESI', 'PT', 'LWF', 'TDS'] as const;
export type DuesKind = typeof duesKinds[number];

export interface Dues {
  kind: DuesKind;
  month: string;
  amount: number;
  paid: number;
  dueDate: string | null;
}

export function getDuesOfPay(
  kind: DuesKind,
  pay: Pick<
    PostedPay,
    | 'pf'
    | 'pfEmployer'
    | 'pfPension'
    | 'esi'
    | 'esiEmployer'
    | 'professionalTax'
    | 'lwf'
    | 'lwfEmployer'
    | 'tds'
  >
): number {
  switch (kind) {
    case 'PF':
      return pay.pf + pay.pfEmployer + pay.pfPension;
    case 'ESI':
      return pay.esi + pay.esiEmployer;
    case 'PT':
      return pay.professionalTax;
    case 'LWF':
      return pay.lwf + pay.lwfEmployer;
    case 'TDS':
      return pay.tds;
  }
}

function getDueDate(kind: DuesKind, month: string): string | null {
  const next = DateTime.fromISO(`${month}-01`).plus({ months: 1 });
  switch (kind) {
    case 'PF':
      return next.set({ day: payrollRules.pf.dueDay }).toISODate();
    case 'ESI':
      return next.set({ day: payrollRules.esi.dueDay }).toISODate();
    case 'TDS':
      // The 7th of the next month, but 30 April for tax deducted in March.
      return next.set({ day: next.month === 4 ? 30 : 7 }).toISODate();
    default:
      // Differs from state to state.
      return null;
  }
}

/** What is owed for a month, what is paid and by when it has to be. */
export async function getDues(
  fyo: Fyo,
  month: string,
  exceptPayment?: string
): Promise<Dues[]> {
  const runs = await getPostedRuns(fyo, month, month);
  const pay = await getPostedPay(fyo, runs);
  const payments = await getRows(
    fyo,
    ModelNameEnum.PayrollDues,
    ['name', 'kind', 'amount'],
    { month, submitted: true, cancelled: false }
  );
  return duesKinds.map((kind) => ({
    kind,
    month,
    amount:
      pay.reduce((total, row) => total + getDuesOfPay(kind, row), 0) +
      (kind === 'PF'
        ? runs.reduce((total, run) => total + run.pfCharges, 0)
        : 0) +
      (kind === 'LWF'
        ? runs.reduce((total, run) => total + run.lwfCharges, 0)
        : 0),
    paid: payments
      .filter((row) => row.kind === kind && toText(row.name) !== exceptPayment)
      .reduce((total, row) => total + toNumber(row.amount), 0),
    dueDate: getDueDate(kind, month),
  }));
}

/** Net pay of a pay run that is not paid out yet, by employee. */
export async function getUnpaidSalaries(
  fyo: Fyo,
  payRun: string,
  exceptPayment?: string
): Promise<Map<string, number>> {
  const runs = (await getPostedRuns(fyo)).filter((run) => run.name === payRun);
  const unpaid = new Map(
    (await getPostedPay(fyo, runs)).map((pay) => [pay.employee, pay.net])
  );
  const payments = (
    await getRows(fyo, ModelNameEnum.SalaryPayment, ['name'], {
      payRun,
      submitted: true,
      cancelled: false,
    })
  )
    .map((row) => toText(row.name))
    .filter((name) => name !== exceptPayment);
  if (payments.length) {
    for (const row of await getRows(
      fyo,
      ModelNameEnum.SalaryPaymentItem,
      ['employee', 'amount'],
      { parent: ['in', payments] }
    )) {
      const employee = toText(row.employee);
      unpaid.set(employee, (unpaid.get(employee) ?? 0) - toNumber(row.amount));
    }
  }
  return unpaid;
}

/** Leave earned in the months paid, less the leave taken. */
export async function getLeaveBalances(
  fyo: Fyo,
  exceptRun?: string
): Promise<
  Map<string, { opening: number; earned: number; taken: number; left: number }>
> {
  const pays = await getPostedPay(
    fyo,
    await getPostedRuns(fyo, undefined, undefined, exceptRun)
  );
  const employees = await getRows(fyo, ModelNameEnum.Employee, [
    'name',
    'leavePerYear',
    'leaveOpening',
  ]);
  return new Map(
    employees.map((row) => {
      const own = pays.filter((pay) => pay.employee === toText(row.name));
      const opening = toNumber(row.leaveOpening);
      const earned = (toNumber(row.leavePerYear) / 12) * own.length;
      const taken = own.reduce((total, pay) => total + pay.paidLeave, 0);
      const left = Number((opening + earned - taken).toFixed(2));
      return [toText(row.name), { opening, earned, taken, left }];
    })
  );
}

// ---------- accounts ----------

export const payrollAccounts = {
  salaryAccount: { name: 'Salary', parent: 'Indirect Expenses' },
  employerPfAccount: { name: 'Employer PF', parent: 'Indirect Expenses' },
  employerEsiAccount: { name: 'Employer ESI', parent: 'Indirect Expenses' },
  employerLwfAccount: { name: 'Employer LWF', parent: 'Indirect Expenses' },
  payableAccount: { name: 'Payroll Payable', parent: 'Accounts Payable' },
  pfAccount: { name: 'PF Payable', parent: 'Duties and Taxes' },
  esiAccount: { name: 'ESI Payable', parent: 'Duties and Taxes' },
  ptAccount: { name: 'Professional Tax Payable', parent: 'Duties and Taxes' },
  lwfAccount: { name: 'LWF Payable', parent: 'Duties and Taxes' },
  tdsAccount: { name: 'TDS on Salary', parent: 'Duties and Taxes' },
  advanceAccount: {
    name: 'Employee Advances',
    parent: 'Loans and Advances (Assets)',
  },
} as const;
export type PayrollAccount = keyof typeof payrollAccounts;

const rootTypes: Record<string, AccountRootTypeEnum> = {
  'Indirect Expenses': AccountRootTypeEnum.Expense,
  'Accounts Payable': AccountRootTypeEnum.Liability,
  'Duties and Taxes': AccountRootTypeEnum.Liability,
  'Loans and Advances (Assets)': AccountRootTypeEnum.Asset,
};

export const duesAccounts: Record<DuesKind, PayrollAccount> = {
  PF: 'pfAccount',
  ESI: 'esiAccount',
  PT: 'ptAccount',
  LWF: 'lwfAccount',
  TDS: 'tdsAccount',
};

export function getPayrollAccount(fyo: Fyo, key: PayrollAccount): string {
  const chosen = fyo.singles.PayrollSettings?.[key] as string | undefined;
  return chosen || payrollAccounts[key].name;
}

/** Makes the accounts a payroll entry needs, the first time it needs them. */
export async function makePayrollAccounts(
  fyo: Fyo,
  keys: PayrollAccount[]
): Promise<void> {
  for (const key of keys) {
    const name = getPayrollAccount(fyo, key);
    if (await fyo.db.exists(ModelNameEnum.Account, name)) {
      continue;
    }
    const { parent } = payrollAccounts[key];
    const rootType = rootTypes[parent];
    const groups = await getRows(
      fyo,
      ModelNameEnum.Account,
      ['name', 'parentAccount'],
      { rootType, isGroup: true }
    );
    const group =
      groups.find((row) => row.name === parent) ??
      groups.find((row) => !row.parentAccount);
    await fyo.doc
      .getNewDoc(ModelNameEnum.Account, {
        name,
        rootType,
        parentAccount: toText(group?.name),
        isGroup: false,
      })
      .sync();
  }
}
