import {
  computeEsi,
  computeIncomeTax,
  computeLwf,
  computePf,
  computeProfessionalTax,
  getEmployedDays,
  getEsiPeriodStart,
  getMonthDates,
  getMonthlyTds,
  getStatutoryWages,
  getTaxableIncome,
  isOverTaxFreeLimit,
  Membership,
  TaxDeclarationValues,
  toRupee,
  WageKind,
} from 'regional/in/payroll-rules';
import { OVERTIME } from './components';

/** What the pay run needs, as plain rupee numbers and ISO dates. */
export interface ComponentInfo {
  type: 'Earning' | 'Deduction';
  wageKind: WageKind;
  taxTreatment: 'Basic' | 'HRA' | 'Taxable' | 'Not Taxed';
  dependsOnDays: boolean;
}

export interface EmployeeInfo {
  name: string;
  gender: string;
  dateOfBirth: string;
  dateOfJoining: string;
  dateOfLeaving: string;
  pan: string;
  uan: string;
  isDaily: boolean;
  salary: { component: string; amount: number }[];
  pfMember: Membership;
  pensionMember: Membership;
  pfOnFullWages: boolean;
  voluntaryPf: number;
  esiMember: Membership;
  hasDisability: boolean;
  state: string;
  noProfessionalTax: boolean;
}

/** One employee's posted pay in another month. */
export interface PastPay {
  month: string;
  epfWages: number;
  epsWages: number;
  esiWages: number;
  pf: number;
  professionalTax: number;
  tds: number;
  basic: number;
  hra: number;
  taxable: number;
}

export interface Advance {
  balance: number;
  monthlyRecovery: number;
}

export interface Declaration extends TaxDeclarationValues {
  earlierSalary: number;
  earlierTax: number;
  /** Tax to deduct each month instead of the calculation */
  fixedTds: number | null;
}

export interface PaySettings {
  hasPf: boolean;
  pfRate: number;
  hasEsi: boolean;
  deductPt: boolean;
  hasLwf: boolean;
  /** A shop that also pays its state's monthly shop workers' fund */
  hasShopFund: boolean;
  dayBasis: 'Calendar' | '30' | '26';
  hoursPerDay: number;
}

export interface PayInput {
  month: string;
  employee: EmployeeInfo;
  settings: PaySettings;
  components: Map<string, ComponentInfo>;
  absentDays: number;
  daysWorked: number;
  paidLeave: number;
  overtimeHours: number;
  adjustments: { component: string; amount: number }[];
  /** Every other month posted for the employee, oldest first */
  past: PastPay[];
  advances: Advance[];
  declaration?: Declaration;
}

export interface PayLine extends ComponentInfo {
  component: string;
  amount: number;
}

export type PayResult = ReturnType<typeof calculatePay>;

/** Working days the law uses to turn monthly wages into a day's. */
export const DAYS_IN_WAGE_MONTH = 26;

const sum = <T>(list: T[], get: (item: T) => number) =>
  list.reduce((total, item) => total + get(item), 0);

function getPaidShare(input: PayInput) {
  const { employee, settings, month, absentDays } = input;
  const { days } = getMonthDates(month);
  const employed = getEmployedDays(
    month,
    employee.dateOfJoining,
    employee.dateOfLeaving
  );
  if (employee.isDaily) {
    const paidDays = input.daysWorked + input.paidLeave;
    return { paidDays, share: paidDays };
  }
  const basis =
    settings.dayBasis === 'Calendar' ? days : Number(settings.dayBasis);
  const share = Math.max(0, employed / days - absentDays / basis);
  return { paidDays: share ? Math.max(0, employed - absentDays) : 0, share };
}

type WagesInput = Pick<
  PayInput,
  'month' | 'employee' | 'settings' | 'components' | 'past'
>;

/** The pay a full month brings, for limits and for the rest of the year. */
function getFullMonth(input: WagesInput): PayLine[] {
  const { employee, components } = input;
  const times = employee.isDaily ? DAYS_IN_WAGE_MONTH : 1;
  return employee.salary.map(({ component, amount }) => ({
    component,
    ...components.get(component)!,
    amount: amount * times,
  }));
}

function getLines(
  input: PayInput,
  share: number,
  fullWages: number
): PayLine[] {
  const { employee, components, settings } = input;
  const lines: PayLine[] = [];
  const add = (component: string, amount: number) => {
    const info = components.get(component);
    if (info && amount) {
      lines.push({ component, ...info, amount });
    }
  };
  for (const { component, amount } of employee.salary) {
    const prorate =
      components.get(component)?.dependsOnDays || employee.isDaily;
    add(component, toRupee(prorate ? amount * share : share ? amount : 0));
  }
  if (input.overtimeHours) {
    // Overtime is paid at twice the ordinary rate of wages.
    const hourly = fullWages / DAYS_IN_WAGE_MONTH / settings.hoursPerDay;
    add(OVERTIME, toRupee(2 * hourly * input.overtimeHours));
  }
  for (const { component, amount } of input.adjustments) {
    add(component, amount);
  }
  return lines;
}

const earnings = (lines: PayLine[]) =>
  lines.filter((line) => line.type === 'Earning');

const taxed = (lines: PayLine[], treatment?: 'Basic' | 'HRA') =>
  sum(
    earnings(lines).filter((line) =>
      treatment
        ? line.taxTreatment === treatment
        : line.taxTreatment !== 'Not Taxed'
    ),
    (line) => line.amount
  );

/** Months of the tax year that are not posted for the employee. */
function getOpenMonths(input: PayInput): string[] {
  const { taxYear } = getMonthDates(input.month);
  const posted = new Set(input.past.map((pay) => pay.month));
  return Array.from({ length: 12 }, (_, i) => {
    const number = ((i + 3) % 12) + 1;
    const year = number >= 4 ? taxYear : taxYear + 1;
    return `${year}-${String(number).padStart(2, '0')}`;
  }).filter((month) => !posted.has(month));
}

/** Months after this one, to the end of the tax year or of the job. */
function getMonthsAhead(input: PayInput): string[] {
  const { dateOfLeaving } = input.employee;
  return getOpenMonths(input).filter(
    (month) =>
      month > input.month && (!dateOfLeaving || dateOfLeaving > `${month}-01`)
  );
}

/** What income tax is worked out on: the year's pay so far plus expected. */
function getYearTaxInput(
  input: PayInput,
  lines: PayLine[],
  full: PayLine[],
  thisMonth: { pf: number; professionalTax: number; taxable: number },
  fullPf: number
) {
  const { employee, declaration } = input;
  const { taxYear } = getMonthDates(input.month);
  const past = input.past.filter(
    (pay) => getMonthDates(pay.month).taxYear === taxYear
  );
  const ahead = getMonthsAhead(input).length;
  const year = (
    key: 'taxable' | 'basic' | 'hra' | 'pf' | 'professionalTax',
    now: number,
    monthly: number
  ) => sum(past, (pay) => pay[key]) + now + monthly * ahead;

  const declared: Declaration = declaration ?? {
    regime: 'New',
    earlierSalary: 0,
    earlierTax: 0,
    fixedTds: null,
  };
  const income = getTaxableIncome(
    taxYear,
    {
      taxable:
        year('taxable', thisMonth.taxable, taxed(full)) +
        declared.earlierSalary,
      basic: year('basic', taxed(lines, 'Basic'), taxed(full, 'Basic')),
      hra: year('hra', taxed(lines, 'HRA'), taxed(full, 'HRA')),
      pf: year('pf', thisMonth.pf, fullPf),
      professionalTax: year(
        'professionalTax',
        thisMonth.professionalTax,
        thisMonth.professionalTax
      ),
    },
    declared
  );
  const born = Number(employee.dateOfBirth.slice(0, 4));
  return {
    taxYear,
    regime: declared.regime,
    income,
    // Sixty or eighty at any time up to 31 March
    age: born
      ? taxYear + 1 - born - (employee.dateOfBirth.slice(5) > '04-01' ? 1 : 0)
      : 0,
  };
}

function getTds(
  input: PayInput,
  lines: PayLine[],
  full: PayLine[],
  thisMonth: { pf: number; professionalTax: number; taxable: number },
  fullPf: number
): number {
  const { employee, declaration } = input;
  if (!thisMonth.taxable) {
    return 0;
  }
  if (declaration && declaration.fixedTds !== null) {
    return Math.min(declaration.fixedTds, thisMonth.taxable);
  }
  const { taxYear } = getMonthDates(input.month);
  const past = input.past.filter(
    (pay) => getMonthDates(pay.month).taxYear === taxYear
  );
  const annualTax = computeIncomeTax(
    getYearTaxInput(input, lines, full, thisMonth, fullPf)
  );
  return Math.min(
    thisMonth.taxable,
    getMonthlyTds({
      taxYear,
      annualTax,
      deductedSoFar:
        sum(past, (pay) => pay.tds) + (declaration?.earlierTax ?? 0),
      monthsLeft: getMonthsAhead(input).length + 1,
      taxableThisMonth: thisMonth.taxable,
      hasPan: !!employee.pan,
    })
  );
}

function getAdvance(input: PayInput, left: number, gross: number): number {
  const { dateOfLeaving } = input.employee;
  const { end } = getMonthDates(input.month);
  const isLast = !!dateOfLeaving && dateOfLeaving <= end;
  const due = sum(input.advances, ({ balance, monthlyRecovery }) =>
    isLast ? balance : Math.min(balance, monthlyRecovery)
  );
  // Deductions may take at most half of the pay (Code on Wages, s.18(3)).
  const taken = gross - left;
  const room = isLast ? left : Math.floor(gross / 2) - taken;
  return Math.max(0, Math.min(due, room));
}

/** Statutory wages and the PF on them, which depend on each other. */
function getWageRules(input: WagesInput) {
  const { employee, settings, month } = input;
  const full = getFullMonth(input);
  const toKinds = (lines: PayLine[]) =>
    earnings(lines).map((line) => ({
      kind: line.wageKind,
      amount: line.amount,
    }));
  const earlier = input.past.filter((pay) => pay.month < month);
  // Nobody pays PF before joining, so it can't push someone over the limit.
  const wagesBeforePf = getStatutoryWages(toKinds(full));
  const getPf = (earnedWages: number) =>
    computePf({
      month,
      fullWages: wagesBeforePf,
      earnedWages,
      member: settings.hasPf ? employee.pfMember : 'No',
      wasMember: !!employee.uan || earlier.some((pay) => pay.epfWages > 0),
      pensionMember: employee.pensionMember,
      wasPensionMember: earlier.some((pay) => pay.epsWages > 0),
      onFullWages: employee.pfOnFullWages,
      voluntary: employee.voluntaryPf,
      rate: settings.pfRate,
      dateOfBirth: employee.dateOfBirth || null,
    });
  const toWages = (lines: PayLine[]) =>
    getStatutoryWages(toKinds(lines), (wages) => {
      const { employer, pension } = getPf(wages);
      return employer + pension;
    });
  return { full, earlier, getPf, toWages, fullWages: toWages(full) };
}

/** Wages of a full month under the labour codes. */
export function getFullMonthWages(input: WagesInput): number {
  return getWageRules(input).fullWages;
}

/** One employee's pay for the month: earnings, deductions and dues. */
export function calculatePay(input: PayInput) {
  const { employee, settings, month, past } = input;
  const { paidDays, share } = getPaidShare(input);
  const { full, earlier, getPf, toWages, fullWages } = getWageRules(input);
  const lines = getLines(input, share, fullWages);
  const wages = toWages(lines);
  const gross = sum(earnings(lines), (line) => line.amount);
  const taxable = taxed(lines);

  const pf = getPf(wages);

  const periodStart = getEsiPeriodStart(month);
  const esi = computeEsi({
    month,
    fullWages,
    earnedWages: toWages(lines.filter((line) => line.wageKind !== 'Not ESI')),
    paidDays,
    member: settings.hasEsi ? employee.esiMember : 'No',
    coveredInPeriod: earlier.some(
      (pay) => pay.esiWages > 0 && pay.month >= periodStart
    ),
    hasDisability: employee.hasDisability,
  });

  const fullPf = pf.employee ? getPf(fullWages).employee : 0;
  const { taxYear } = getMonthDates(month);
  const thisYear = past.filter(
    (pay) => getMonthDates(pay.month).taxYear === taxYear
  );
  const professionalTax =
    settings.deductPt && !employee.noProfessionalTax
      ? computeProfessionalTax({
          month,
          state: employee.state,
          gender: employee.gender,
          gross: taxable,
          halfYearGross:
            taxable +
            sum(
              // The half-years are April to September and October to March.
              earlier.filter((pay) => pay.month >= periodStart),
              (pay) => pay.taxable
            ),
          yearGross:
            taxable +
            sum(thisYear, (pay) => pay.taxable) +
            taxed(full) * getMonthsAhead(input).length,
          paidInYear: sum(thisYear, (pay) => pay.professionalTax),
          paysIncomeTax: isOverTaxFreeLimit(
            getYearTaxInput(
              input,
              lines,
              full,
              { pf: pf.employee, professionalTax: 0, taxable },
              fullPf
            )
          ),
        })
      : 0;

  const lwf = settings.hasLwf
    ? computeLwf({
        month,
        state: employee.state,
        wages: gross,
        isShop: settings.hasShopFund,
      })
    : { employee: 0, employer: 0 };

  const tds = getTds(
    input,
    lines,
    full,
    { pf: pf.employee, professionalTax, taxable },
    fullPf
  );

  const otherDeductions = sum(
    lines.filter((line) => line.type === 'Deduction'),
    (line) => line.amount
  );
  const statutory =
    pf.employee + esi.employee + professionalTax + lwf.employee + tds;
  const left = gross - statutory - otherDeductions;
  const advance = getAdvance(input, left, gross);

  return {
    lines,
    paidDays,
    gross,
    deductions: gross - left + advance,
    net: left - advance,
    pf: pf.employee,
    esi: esi.employee,
    professionalTax,
    lwf: lwf.employee,
    tds,
    advance,
    otherDeductions,
    pfEmployer: pf.employer,
    pfPension: pf.pension,
    esiEmployer: esi.employer,
    lwfEmployer: lwf.employer,
    fullWages,
    wages,
    epfWages: pf.epfWages,
    epsWages: pf.epsWages,
    edliWages: pf.edliWages,
    esiWages: esi.wages,
    taxable,
  };
}

/**
 * Months of the tax year the employee worked before this one that were paid
 * outside Ledra, if leaving them out makes the tax too low.
 */
export function getMonthsWithoutPay(input: PayInput, tds: number): string[] {
  const { employee, month, declaration } = input;
  if (declaration?.earlierSalary || (declaration?.fixedTds ?? null) !== null) {
    return [];
  }
  const joined = employee.dateOfJoining.slice(0, 7);
  const months = getOpenMonths(input).filter(
    (open) => open >= joined && open < month
  );
  if (!months.length) {
    return [];
  }
  const { taxable } = calculatePay(input);
  const likely = calculatePay({
    ...input,
    declaration: {
      regime: 'New',
      earlierTax: 0,
      fixedTds: null,
      ...declaration,
      earlierSalary: taxable * months.length,
    },
  });
  return likely.tds > tds ? months : [];
}
