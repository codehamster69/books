import { Fyo } from 'fyo';
import { DateTime } from 'luxon';
import {
  getMonthLabel,
  getPostedLines,
  getPostedPay,
  getPostedRuns,
  getRows,
  getTaxYearMonths,
  toDay,
  toNumber,
} from 'models/regionalModels/in/payroll/data';
import { ModelNameEnum } from 'models/types';
import { getMonthDates } from 'regional/in/payroll-rules';
import type { Payslip } from 'utils/payslip';

export type PayslipRow = Payslip & { employee: string; email: string };

async function getCompany(fyo: Fyo) {
  const print = fyo.singles.PrintSettings;
  const company = (print?.companyName ??
    fyo.singles.AccountingSettings?.companyName ??
    '') as string;
  const address = print?.address
    ? await fyo.db.getAllRaw(ModelNameEnum.Address, {
        fields: ['addressDisplay'],
        filters: { name: String(print.address) },
      })
    : [];
  const display = address[0]?.addressDisplay as string | undefined;
  return { company, address: display ?? '' };
}

/** A payslip for everyone in a posted pay run. */
export async function loadPayslips(
  fyo: Fyo,
  payRun: string
): Promise<PayslipRow[]> {
  const runs = await getPostedRuns(fyo);
  const run = runs.find(({ name }) => name === payRun);
  if (!run) {
    return [];
  }

  // Everything posted up to and including this pay run.
  const upTo = runs.filter(
    (other) =>
      other.month < run.month ||
      (other.month === run.month && Number(other.name) <= Number(run.name))
  );
  const past = await getPostedPay(fyo, upTo);
  const [yearStart] = getTaxYearMonths(getMonthDates(run.month).taxYear);
  const lines = await getPostedLines(fyo, [run]);
  const employees = new Map(
    (
      await getRows(fyo, ModelNameEnum.Employee, [
        'name',
        'officialName',
        'employeeCode',
        'designation',
        'department',
        'dateOfJoining',
        'pan',
        'uan',
        'esiNumber',
        'bankAccountNumber',
        'email',
        'leavePerYear',
        'leaveOpening',
      ])
    ).map((row) => [String(row.name), row])
  );
  const company = await getCompany(fyo);

  return past
    .filter((pay) => pay.payRun === run.name)
    .map((pay) => {
      const details = employees.get(pay.employee) ?? {};
      const text = (key: string) =>
        (details[key] as string | null | undefined) ?? '';
      const own = past.filter((other) => other.employee === pay.employee);
      const year = own.filter((other) => other.month >= yearStart);
      const joined = toDay(details.dateOfJoining);
      const getLines = (type: string) =>
        lines
          .filter((l) => l.employee === pay.employee && l.type === type)
          .map((l) => ({ label: l.component, amount: l.amount }));
      // As in getLeaveBalances, but as it stood after this pay run.
      const leave =
        toNumber(details.leaveOpening) +
        (toNumber(details.leavePerYear) / 12) * own.length -
        own.reduce((total, other) => total + other.paidLeave, 0);

      return {
        ...company,
        employee: pay.employee,
        email: text('email'),
        monthLabel: getMonthLabel(run.month),
        name: text('officialName') || pay.employee,
        code: text('employeeCode'),
        designation: text('designation'),
        department: text('department'),
        joiningDate: joined
          ? fyo.format(DateTime.fromISO(joined).toJSDate(), 'Date')
          : '',
        pan: text('pan'),
        uan: text('uan'),
        esiNumber: text('esiNumber'),
        bankAccountNumber: text('bankAccountNumber'),
        paidDays: pay.paidDays,
        unpaidDays: pay.absentDays,
        earnings: getLines('Earning'),
        otherDeductions: getLines('Deduction'),
        pf: pay.pf,
        esi: pay.esi,
        professionalTax: pay.professionalTax,
        lwf: pay.lwf,
        tds: pay.tds,
        advance: pay.advance,
        gross: pay.gross,
        deductions: pay.deductions,
        net: pay.net,
        pfEmployer: pay.pfEmployer + pay.pfPension,
        esiEmployer: pay.esiEmployer,
        yearGross: year.reduce((total, other) => total + other.gross, 0),
        yearTds: year.reduce((total, other) => total + other.tds, 0),
        leaveBalance: Number(leave.toFixed(2)),
      };
    })
    .sort((a, b) => a.employee.localeCompare(b.employee));
}
