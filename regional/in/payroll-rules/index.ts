/**
 * Indian payroll law as data (rules.json, professionalTax.json,
 * labourWelfareFund.json) and the arithmetic on it. Amounts are rupees.
 * See meta.json for the sources and for what a CA still has to confirm.
 */
import { DateTime } from 'luxon';
import lwfData from './labourWelfareFund.json';
import professionalTaxData from './professionalTax.json';
import rules from './rules.json';
import type { LwfRule, ProfessionalTaxRule, TaxRegime } from './types';

export type { TaxRegime } from './types';
export { rules as payrollRules };

/** `percent` has at most two decimals, so this works in whole numbers. */
function percentOf(amount: number, percent: number): number {
  return (amount * Math.round(percent * 100)) / 10000;
}

/** To the nearest rupee, fifty paise up (EPF Scheme 2026, para 18(5)). */
export function toRupee(amount: number): number {
  return Math.floor(Number((amount + 0.5).toFixed(6)));
}

/** To the next higher rupee (Social Security Rules 2026, rule 19). */
function upToRupee(amount: number): number {
  return Math.ceil(Number(amount.toFixed(6)));
}

// ---------- wages (Code on Social Security, s.2(88)) ----------

/**
 * Pay that counts as wages, the allowances s.2(88)(a) to (i) leaves out as
 * long as they are not over half of everything, and payments that are neither.
 * 'Not ESI' is wages for everything but ESI: ESIC takes nothing on the arrears
 * of a raise for the months before it was announced (its FAQ booklet, Q16).
 */
export type WageKind = 'Wages' | 'Not ESI' | 'Allowance' | 'Not Wages';

/**
 * The employer's provident fund and pension money is one of those exclusions,
 * clause (c), and is itself a share of the wages: `getEmployerPf` works it out.
 */
export function getStatutoryWages(
  lines: { kind: WageKind; amount: number }[],
  getEmployerPf: (wages: number) => number = () => 0
): number {
  const sum = (kind: WageKind) =>
    lines
      .filter((line) => line.kind === kind)
      .reduce((total, line) => total + line.amount, 0);
  const wages = sum('Wages') + sum('Not ESI');
  const allowances = sum('Allowance');
  const addBack = (employerPf: number) => {
    const excluded = allowances + employerPf;
    const limit = percentOf(wages + excluded, rules.wages.maxExcludedPercent);
    return toRupee(wages + Math.max(0, excluded - limit));
  };
  // Each rupee of wages adds only a few paise of PF, so this settles quickly.
  let result = addBack(0);
  for (;;) {
    const next = addBack(getEmployerPf(result));
    if (next <= result) {
      return result;
    }
    result = next;
  }
}

// ---------- months ----------

export function getMonthDates(month: string) {
  const start = DateTime.fromISO(`${month}-01`);
  return {
    start: start.toISODate(),
    end: start.endOf('month').toISODate(),
    days: start.daysInMonth,
    monthNumber: start.month,
    /** April starts the tax year, so 2026 for April 2026 to March 2027 */
    taxYear: start.month >= 4 ? start.year : start.year - 1,
  };
}

/** Days of the month between joining and leaving, both included. */
export function getEmployedDays(
  month: string,
  joiningDate?: string | null,
  leavingDate?: string | null
): number {
  const { start, end } = getMonthDates(month);
  const from = joiningDate && joiningDate > start ? joiningDate : start;
  const to = leavingDate && leavingDate < end ? leavingDate : end;
  if (from > to) {
    return 0;
  }
  return DateTime.fromISO(to).diff(DateTime.fromISO(from), 'days').days + 1;
}

/** The month a contribution period (April or October) began in. */
export function getEsiPeriodStart(month: string): string {
  const date = DateTime.fromISO(`${month}-01`);
  if (date.month >= 4 && date.month <= 9) {
    return `${date.year}-04`;
  }
  return `${date.month >= 10 ? date.year : date.year - 1}-10`;
}

// ---------- provident fund ----------

/** Parts of a month with their own ceiling, when it changes mid-month. */
function getPfCeilingParts(month: string) {
  const { start, end, days } = getMonthDates(month);
  const { ceilings } = rules.pf;
  const parts: { from: string; days: number; ceiling: number }[] = [];
  ceilings.forEach((entry, i) => {
    const next = ceilings[i + 1]?.from;
    const from = entry.from > start ? entry.from : start;
    const to =
      next && next <= end
        ? DateTime.fromISO(next).minus({ days: 1 }).toISODate()
        : end;
    if (entry.from > end || (next && next <= start) || from > to) {
      return;
    }
    const count =
      DateTime.fromISO(to).diff(DateTime.fromISO(from), 'days').days + 1;
    parts.push({ from, days: count, ceiling: entry.amount });
  });
  return parts.map((part) => ({ ...part, share: part.days / days }));
}

export function getPfCeiling(date: string): number {
  return rules.pf.ceilings.reduce(
    (amount, entry) => (entry.from <= date ? entry.amount : amount),
    rules.pf.ceilings[0].amount
  );
}

export type Membership = 'Automatic' | 'Yes' | 'No';

export interface PfInput {
  month: string;
  /** Wages of a full month, which decide who must be a member */
  fullWages: number;
  /** Wages earned this month, on which contributions are paid */
  earnedWages: number;
  member: Membership;
  wasMember: boolean;
  pensionMember: Membership;
  wasPensionMember: boolean;
  /** Joint option to contribute on wages above the ceiling */
  onFullWages?: boolean;
  /** Extra the employee chose to put in each month */
  voluntary?: number;
  rate?: number;
  dateOfBirth?: string | null;
}

export interface PfResult {
  epfWages: number;
  epsWages: number;
  edliWages: number;
  employee: number;
  pension: number;
  /** Employer's share left for the provident fund after the pension */
  employer: number;
}

const noPf: PfResult = {
  epfWages: 0,
  epsWages: 0,
  edliWages: 0,
  employee: 0,
  pension: 0,
  employer: 0,
};

/** Share of a month's wages that counts for the pension, by age. */
function getPensionShare(month: string, dateOfBirth?: string | null): number {
  if (!dateOfBirth) {
    return 1;
  }
  const { start, end, days } = getMonthDates(month);
  const ends = DateTime.fromISO(dateOfBirth)
    .plus({ years: rules.pf.epsEndAge })
    .toISODate();
  if (ends > end) {
    return 1;
  }
  return ends <= start ? 0 : (Number(ends.slice(8, 10)) - 1) / days;
}

export function computePf(input: PfInput): PfResult {
  if (input.member === 'No' || input.earnedWages <= 0) {
    return noPf;
  }
  let epf = 0;
  let eps = 0;
  let edli = 0;
  for (const { share, ceiling } of getPfCeilingParts(input.month)) {
    const within = input.fullWages <= ceiling;
    if (input.member !== 'Yes' && !input.wasMember && !within) {
      continue;
    }
    const capped = Math.min(input.earnedWages, ceiling) * share;
    epf += input.onFullWages ? input.earnedWages * share : capped;
    edli += capped;
    if (
      input.pensionMember === 'Yes' ||
      (input.pensionMember === 'Automatic' &&
        (input.wasPensionMember || within))
    ) {
      eps += capped;
    }
  }

  const epfWages = toRupee(epf);
  if (!epfWages) {
    return noPf;
  }
  const epsWages = toRupee(
    eps * getPensionShare(input.month, input.dateOfBirth)
  );
  const rate = input.rate ?? rules.pf.rate;
  const employerTotal = toRupee(percentOf(epfWages, rate));
  const pension = Math.min(
    toRupee(percentOf(epsWages, rules.pf.epsRate)),
    employerTotal
  );
  return {
    epfWages,
    epsWages,
    edliWages: toRupee(edli),
    employee: employerTotal + toRupee(input.voluntary ?? 0),
    pension,
    employer: employerTotal - pension,
  };
}

/** EDLI and administration charges, worked out for the whole business. */
export function getPfCharges(totals: { epfWages: number; edliWages: number }) {
  if (!totals.epfWages) {
    return { edli: 0, admin: 0 };
  }
  return {
    edli: toRupee(percentOf(totals.edliWages, rules.pf.edliRate)),
    admin: Math.max(
      toRupee(percentOf(totals.epfWages, rules.pf.adminRate)),
      rules.pf.adminMinimum
    ),
  };
}

// ---------- ESI ----------

export function getEsiCeiling(month: string, hasDisability = false): number {
  const { end } = getMonthDates(month);
  const entry =
    [...rules.esi.ceilings].reverse().find((row) => row.from <= end) ??
    rules.esi.ceilings[0];
  return hasDisability ? entry.disability : entry.amount;
}

export function computeEsi(input: {
  month: string;
  fullWages: number;
  earnedWages: number;
  paidDays: number;
  member: Membership;
  /** Already covered in this contribution period, which then runs to its end */
  coveredInPeriod: boolean;
  hasDisability?: boolean;
}) {
  const covered =
    input.member !== 'No' &&
    (input.member === 'Yes' ||
      input.coveredInPeriod ||
      input.fullWages <= getEsiCeiling(input.month, input.hasDisability));
  if (!covered || input.earnedWages <= 0) {
    return { wages: 0, employee: 0, employer: 0 };
  }
  const wages = toRupee(input.earnedWages);
  const daily = wages / Math.max(input.paidDays, 1);
  return {
    wages,
    employee:
      daily <= rules.esi.employeeExemptDailyWage
        ? 0
        : upToRupee(percentOf(wages, rules.esi.employeeRate)),
    employer: upToRupee(percentOf(wages, rules.esi.employerRate)),
  };
}

// ---------- professional tax and labour welfare fund ----------

type StateRules = {
  state: string;
  rules: ProfessionalTaxRule[];
  checked: string;
};
const professionalTaxStates = (
  professionalTaxData as unknown as { states: StateRules[] }
).states;

export function getProfessionalTaxStates(): string[] {
  return professionalTaxStates.map((entry) => entry.state);
}

export function computeProfessionalTax(input: {
  month: string;
  state?: string | null;
  gender?: string | null;
  gross: number;
  /** Gross pay of the half-year up to and including this month */
  halfYearGross: number;
  /** Gross pay of the tax year: paid so far plus expected */
  yearGross: number;
  /** Professional tax taken in the other months of the tax year */
  paidInYear?: number;
  /** The year's taxable income is over the income-tax free limit */
  paysIncomeTax?: boolean;
}): number {
  const { start, end, monthNumber } = getMonthDates(input.month);
  if (input.gross <= 0) {
    return 0;
  }
  const rule = professionalTaxStates
    .find((entry) => entry.state === input.state)
    ?.rules.find(
      (row) =>
        (!row.from || row.from <= end) &&
        (!row.to || row.to >= start) &&
        (row.appliesTo === 'all' ||
          (row.appliesTo === 'women') === (input.gender === 'Female'))
    );
  if (!rule) {
    return 0;
  }
  if (rule.deduct !== 'monthly' && !rule.deductMonths?.includes(monthNumber)) {
    return 0;
  }
  if (rule.incomeTaxPayersOnly && !input.paysIncomeTax) {
    return 0;
  }
  const salary = {
    month: input.gross,
    halfYear: input.halfYearGross,
    year: input.yearGross,
  }[rule.salaryBasis];
  const slab = rule.slabs.find(
    (row) => row.upTo === null || salary <= row.upTo
  );
  if (!slab) {
    return 0;
  }
  if (rule.deduct === 'yearly') {
    // A later month takes only what the earlier one did not.
    return Math.max(0, slab.amount - (input.paidInYear ?? 0));
  }
  return slab.specialMonth?.month === monthNumber
    ? slab.specialMonth.amount
    : slab.amount;
}

export function getLwfRule(
  month: string,
  state?: string | null
): LwfRule | undefined {
  const { end } = getMonthDates(month);
  return (lwfData as unknown as { states: LwfRule[] }).states
    .filter((row) => row.state === state && (row.from ?? '') <= end)
    .pop();
}

/** What the employer still owes to reach the least a state accepts. */
export function getLwfShortfall(
  month: string,
  state: string,
  employerTotal: number
): number {
  const rule = getLwfRule(month, state);
  const { monthNumber } = getMonthDates(month);
  if (!rule?.employerMinimum || !rule.months.includes(monthNumber)) {
    return 0;
  }
  return employerTotal ? Math.max(0, rule.employerMinimum - employerTotal) : 0;
}

export function computeLwf(input: {
  month: string;
  state?: string | null;
  wages: number;
  /** Shop workers of some states are in a fund of their own, paid monthly */
  isShop?: boolean;
}): { employee: number; employer: number } {
  const rule = getLwfRule(input.month, input.state);
  if (input.isShop && rule?.shopFund) {
    return input.wages > 0 ? rule.shopFund : { employee: 0, employer: 0 };
  }
  return getLwfOfMonth(input, rule);
}

function getLwfOfMonth(
  input: { month: string; wages: number },
  rule?: LwfRule
): { employee: number; employer: number } {
  const { monthNumber } = getMonthDates(input.month);
  const none = { employee: 0, employer: 0 };
  if (
    !rule ||
    input.wages <= 0 ||
    !rule.months.includes(monthNumber) ||
    (rule.maxWage && input.wages > rule.maxWage)
  ) {
    return none;
  }
  if (rule.percent) {
    const { employee, employer, employeeMax, employerMax } = rule.percent;
    return {
      employee: toRupee(
        Math.min(percentOf(input.wages, employee), employeeMax ?? Infinity)
      ),
      employer: toRupee(
        Math.min(percentOf(input.wages, employer), employerMax ?? Infinity)
      ),
    };
  }
  if (rule.slabs) {
    const slab = rule.slabs.find(
      (row) => row.upTo === null || input.wages <= row.upTo
    );
    return slab ? { employee: slab.employee, employer: slab.employer } : none;
  }
  return { employee: rule.employee ?? 0, employer: rule.employer ?? 0 };
}

// ---------- income tax on salary ----------

export function getIncomeTaxRules(taxYear: number) {
  const { incomeTax } = rules;
  return (
    [...incomeTax].reverse().find((row) => row.fromYear <= taxYear) ??
    incomeTax[0]
  );
}

type Slab = { upTo: number | null; percent: number };

function applySlabs(income: number, slabs: Slab[]): number {
  let tax = 0;
  let from = 0;
  for (const { upTo, percent } of slabs) {
    const to = Math.min(income, upTo ?? Infinity);
    if (to > from) {
      tax += percentOf(to - from, percent);
    }
    from = upTo ?? Infinity;
  }
  return tax;
}

function getSlabs(taxYear: number, regime: TaxRegime, age: number): Slab[] {
  const year = getIncomeTaxRules(taxYear);
  if (regime === 'New' || age < 60) {
    return year[regime].slabs;
  }
  const nil = age >= 80 ? year.Old.superSeniorNilUpTo : year.Old.seniorNilUpTo;
  return [
    { upTo: nil, percent: 0 },
    ...year.Old.slabs.filter((slab) => slab.upTo === null || slab.upTo > nil),
  ];
}

/** Over the income on which no tax is charged, whatever the rebate. */
export function isOverTaxFreeLimit(input: {
  taxYear: number;
  regime: TaxRegime;
  income: number;
  age?: number;
}): boolean {
  const [free] = getSlabs(input.taxYear, input.regime, input.age ?? 0);
  return input.income > (free.upTo ?? 0);
}

/** Year's income tax with rebate, surcharge, marginal relief and cess. */
export function computeIncomeTax(input: {
  taxYear: number;
  regime: TaxRegime;
  /** Taxable income after every deduction */
  income: number;
  /** Age on 31 March, the end of the tax year */
  age?: number;
}): number {
  const year = getIncomeTaxRules(input.taxYear);
  const { rebate, surcharge } = year[input.regime];
  const slabs = getSlabs(input.taxYear, input.regime, input.age ?? 0);
  // Income is rounded to ten rupees, as in the return.
  const income = Math.max(0, Math.round(input.income / 10) * 10);

  let tax = applySlabs(income, slabs);
  if (income <= rebate.upToIncome) {
    tax = Math.max(0, tax - rebate.maximum);
  } else if (rebate.marginal) {
    tax = Math.min(tax, income - rebate.upToIncome);
  }

  const withSurcharge = (base: number, count: number) =>
    base + percentOf(base, count ? surcharge[count - 1].percent : 0);
  const level = surcharge.filter((row) => income > row.above).length;
  if (level) {
    const { above } = surcharge[level - 1];
    // Never more than the tax at the limit plus the income over it.
    const atLimit = withSurcharge(applySlabs(above, slabs), level - 1);
    tax = Math.min(withSurcharge(tax, level), atLimit + (income - above));
  }
  return toRupee(tax + percentOf(tax, year.cessPercent));
}

export interface TaxDeclarationValues {
  regime: TaxRegime;
  /** Rent paid in the year */
  rentPaid?: number;
  metro?: boolean;
  /** Savings under section 123 (earlier 80C), besides the PF from salary */
  savings?: number;
  /** Health insurance under section 126 (earlier 80D) */
  healthInsurance?: number;
  homeLoanInterest?: number;
  otherDeductions?: number;
  otherIncome?: number;
}

export interface YearSalary {
  /** All taxable pay */
  taxable: number;
  basic: number;
  hra: number;
  pf: number;
  professionalTax: number;
}

/** Taxable income of the year from salary and what the employee declared. */
export function getTaxableIncome(
  taxYear: number,
  salary: YearSalary,
  declared: TaxDeclarationValues
): number {
  const year = getIncomeTaxRules(taxYear);
  const { standardDeduction } = year[declared.regime];
  const income = salary.taxable + (declared.otherIncome ?? 0);
  if (declared.regime === 'New') {
    return Math.max(0, income - Math.min(standardDeduction, salary.taxable));
  }
  const hraPercent = year.hraSalaryPercent[declared.metro ? 'metro' : 'other'];
  const hraExempt = Math.max(
    0,
    Math.min(
      salary.hra,
      (declared.rentPaid ?? 0) - percentOf(salary.basic, 10),
      percentOf(salary.basic, hraPercent)
    )
  );
  const deductions =
    hraExempt +
    Math.min(standardDeduction, salary.taxable) +
    Math.min(salary.professionalTax, year.maxProfessionalTax) +
    Math.min((declared.savings ?? 0) + salary.pf, year.maxSection123) +
    (declared.healthInsurance ?? 0) +
    Math.min(declared.homeLoanInterest ?? 0, year.maxHomeLoanInterest) +
    (declared.otherDeductions ?? 0);
  return Math.max(0, income - deductions);
}

/** This month's TDS: the year's tax still due, spread over what is left. */
export function getMonthlyTds(input: {
  taxYear: number;
  annualTax: number;
  deductedSoFar: number;
  /** Pay months left in the tax year, this one included */
  monthsLeft: number;
  taxableThisMonth: number;
  hasPan: boolean;
}): number {
  const { noPanPercent } = getIncomeTaxRules(input.taxYear);
  const due = Math.max(0, input.annualTax - input.deductedSoFar);
  const tds = upToRupee(due / Math.max(1, input.monthsLeft));
  if (input.annualTax > 0 && !input.hasPan) {
    return Math.max(
      tds,
      upToRupee(percentOf(input.taxableThisMonth, noPanPercent))
    );
  }
  return tds;
}

// ---------- gratuity and bonus ----------

/** Completed years, a part over six months counting as one. */
export function getGratuityYears(joiningDate: string, onDate: string): number {
  const { years, months, days } = DateTime.fromISO(onDate)
    .plus({ days: 1 })
    .diff(DateTime.fromISO(joiningDate), ['years', 'months', 'days'])
    .toObject();
  const over = (months ?? 0) > 6 || (months === 6 && (days ?? 0) > 0);
  return Math.max(0, (years ?? 0) + (over ? 1 : 0));
}

export function getGratuity(monthlyWages: number, years: number): number {
  const { daysPerYear, daysPerMonth, maximum } = rules.gratuity;
  return Math.min(
    maximum,
    toRupee((monthlyWages * daysPerYear * years) / daysPerMonth)
  );
}

/** Statutory bonus on the wages of the year's months, at a percentage. */
export function getStatutoryBonus(input: {
  months: { fullWages: number; earnedWages: number; paidDays: number }[];
  percent: number;
  /** State minimum wage a month, when it is over the calculation limit */
  minimumWage?: number;
}): number {
  const { bonus } = rules;
  const limit = Math.max(bonus.calculationWage, input.minimumWage ?? 0);
  const months = input.months.filter(
    (month) => month.fullWages <= bonus.eligibilityWage
  );
  const days = months.reduce((total, month) => total + month.paidDays, 0);
  if (days < bonus.minimumDays) {
    return 0;
  }
  const base = months.reduce(
    (total, month) =>
      total +
      (month.fullWages > limit
        ? (limit * month.earnedWages) / month.fullWages
        : month.earnedWages),
    0
  );
  return Math.max(toRupee(percentOf(base, input.percent)), bonus.minimumAmount);
}
