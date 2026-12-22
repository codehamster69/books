import type { Fyo } from 'fyo';
import {
  getGratuity,
  getGratuityYears,
  getMonthDates,
  getStatutoryBonus,
  getStatutoryWages,
  payrollRules,
} from 'regional/in/payroll-rules';
import { ModelNameEnum } from 'models/types';
import { DAYS_IN_WAGE_MONTH, EmployeeInfo } from './calculate';
import { BONUS, GRATUITY, LEAVE_ENCASHMENT } from './components';
import {
  getComponents,
  getEmployees,
  getLeaveBalances,
  getPostedPay,
  getPostedRuns,
  getRows,
  getTaxYearMonths,
  toNumber,
} from './data';

interface RunLike {
  fyo: Fyo;
  month?: string;
  name?: string;
}

export type ExtraPay = { employee: string; component: string; amount: number };

/** Wages of a full month under the labour codes, for each employee. */
export async function getMonthlyWages(
  fyo: Fyo,
  employees: EmployeeInfo[]
): Promise<Map<string, number>> {
  const components = await getComponents(fyo);
  return new Map(
    employees.map((employee) => [
      employee.name,
      getStatutoryWages(
        employee.salary
          .filter(
            (item) => components.get(item.component)?.type !== 'Deduction'
          )
          .map((item) => ({
            kind: components.get(item.component)?.wageKind ?? 'Wages',
            amount: item.amount * (employee.isDaily ? DAYS_IN_WAGE_MONTH : 1),
          }))
      ),
    ])
  );
}

const noMinimumService = ['End of Fixed Term', 'Disabled', 'Died'];

/** Gratuity due on leaving on a day, and the years it counts. */
export function getGratuityDue(
  monthlyWages: number,
  dateOfJoining: string,
  dateOfLeaving: string,
  leavingReason: string
): { years: number; amount: number; isDue: boolean } {
  const years = getGratuityYears(dateOfJoining, dateOfLeaving);
  const isFull = getServiceDays(dateOfJoining, dateOfLeaving);
  const isDue =
    isFull >= payrollRules.gratuity.minYears ||
    noMinimumService.includes(leavingReason);
  // Pro rata for a fixed term or a death, which need no five years.
  const counted =
    isFull < payrollRules.gratuity.minYears && isDue ? isFull : years;
  return { years, isDue, amount: getGratuity(monthlyWages, counted) };
}

/** Service in years with a fraction, by the calendar. */
function getServiceDays(from: string, to: string): number {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  let years = end.getUTCFullYear() - start.getUTCFullYear();
  const anniversary = new Date(start);
  anniversary.setUTCFullYear(start.getUTCFullYear() + years);
  if (anniversary > end) {
    years -= 1;
    anniversary.setUTCFullYear(start.getUTCFullYear() + years);
  }
  const days = (end.getTime() - anniversary.getTime()) / 86400000;
  return years + days / 365;
}

/** Gratuity and unused leave of the employees who leave in the month. */
export async function getFinalDues(run: RunLike): Promise<ExtraPay[]> {
  const { fyo, month } = run;
  const { start, end } = getMonthDates(month!);
  const leaving = (await getEmployees(fyo)).filter(
    ({ dateOfLeaving }) =>
      dateOfLeaving && dateOfLeaving >= start && dateOfLeaving <= end
  );
  const wages = await getMonthlyWages(fyo, leaving);
  const reasons = new Map(
    (await getRows(fyo, ModelNameEnum.Employee, ['name', 'leavingReason'])).map(
      (row) => [String(row.name), String(row.leavingReason ?? '')]
    )
  );
  const leave = await getLeaveBalances(fyo, String(run.name));
  return leaving.flatMap((employee) => {
    const { name, dateOfJoining, dateOfLeaving } = employee;
    const monthly = wages.get(name)!;
    const gratuity = getGratuityDue(
      monthly,
      dateOfJoining,
      dateOfLeaving,
      reasons.get(name) ?? ''
    );
    const left = Math.max(0, leave.get(name)?.left ?? 0);
    return [
      {
        employee: name,
        component: GRATUITY,
        amount: gratuity.isDue ? gratuity.amount : 0,
      },
      {
        employee: name,
        component: LEAVE_ENCASHMENT,
        amount: Math.round((monthly / DAYS_IN_WAGE_MONTH) * left),
      },
    ];
  });
}

/** Statutory bonus on the wages of a tax year, for each employee. */
export async function getYearBonus(
  fyo: Fyo,
  taxYear: number
): Promise<
  { employee: string; wages: number; paidDays: number; bonus: number }[]
> {
  const settings = fyo.singles.PayrollSettings;
  const pays = await getPostedPay(
    fyo,
    await getPostedRuns(fyo, ...getTaxYearMonths(taxYear))
  );
  return [...new Set(pays.map((pay) => pay.employee))]
    .sort()
    .map((employee) => {
      const own = pays.filter((pay) => pay.employee === employee);
      return {
        employee,
        wages: own.reduce((total, pay) => total + pay.wages, 0),
        paidDays: own.reduce((total, pay) => total + pay.paidDays, 0),
        bonus: getStatutoryBonus({
          months: own.map((pay) => ({
            fullWages: pay.fullWages,
            earnedWages: pay.wages,
            paidDays: pay.paidDays,
          })),
          percent:
            toNumber(settings?.bonusPercent) ||
            payrollRules.bonus.minimumPercent,
          minimumWage: toNumber(
            (settings?.minimumWage as { float: number } | undefined)?.float
          ),
        }),
      };
    });
}

/** Last tax year's bonus, which is due within eight months of its end. */
export async function getBonusDues(run: RunLike): Promise<ExtraPay[]> {
  const { taxYear } = getMonthDates(run.month!);
  return (await getYearBonus(run.fyo, taxYear - 1)).map((row) => ({
    employee: row.employee,
    component: BONUS,
    amount: row.bonus,
  }));
}
