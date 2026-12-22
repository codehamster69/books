/**
 * The files a business uploads every month: EPFO's ECR text file, the ESIC
 * contribution sheet and the bank's salary list. Plain rows, rupee numbers.
 */
import { t } from 'fyo';
import { getMonthLabel } from 'models/regionalModels/in/payroll/data';

/** One employee's posted pay of a month, with the details the files need. */
export interface PayrollFileRow {
  employee: string;
  officialName: string;
  uan: string;
  pfMember: string;
  esiNumber: string;
  esiMember: string;
  bankAccountNumber: string;
  ifsc: string;
  dateOfLeaving: string;
  leavingReason: string;
  gross: number;
  /** Net pay still to be paid out */
  unpaid: number;
  paidDays: number;
  absentDays: number;
  pf: number;
  pfEmployer: number;
  pfPension: number;
  epfWages: number;
  epsWages: number;
  edliWages: number;
  esiWages: number;
}

export interface FileProblem {
  message: string;
  employee: string;
}

export const esiHeader = [
  'IP Number (10 digits)',
  'IP Name (only letters and spaces)',
  'No of Days for which wages paid/payable during the month',
  'Total Monthly Wages',
  'Reason Code for Zero workings days(numeric only; provide 0 for all other reasons)',
  'Last Working Day',
];

const reasonCodes: Record<string, string> = {
  Resigned: '2',
  Terminated: '2',
  'End of Fixed Term': '2',
  Disabled: '2',
  Retired: '3',
  Died: '5',
  Retrenched: '10',
};

const getName = (row: PayrollFileRow) => row.officialName || row.employee;
const whole = (value: number) => String(Math.round(value));
const getEsiName = (row: PayrollFileRow) =>
  getName(row)
    .replace(/[^A-Za-z]+/g, ' ')
    .trim();

// A member without pay for the whole month is reported with zero wages.
const inEcr = (row: PayrollFileRow) =>
  row.epfWages > 0 || (!row.paidDays && !!row.uan && row.pfMember !== 'No');
const inEsi = (row: PayrollFileRow) =>
  row.esiWages > 0 ||
  (!row.paidDays && !!row.esiNumber && row.esiMember !== 'No');
const inBank = (row: PayrollFileRow) => row.unpaid > 0;
const hasBank = (row: PayrollFileRow) => !!(row.bankAccountNumber && row.ifsc);

export function buildEcr(rows: PayrollFileRow[]): string {
  return rows
    .filter(inEcr)
    .map((row) =>
      [
        row.uan,
        getName(row)
          .replace(/[#~\r\n]+/g, ' ')
          .toUpperCase(),
        ...[
          row.gross,
          row.epfWages,
          row.epsWages,
          row.edliWages,
          row.pf,
          row.pfPension,
          row.pfEmployer,
          row.absentDays,
          0, // refund of advances
        ].map(whole),
      ].join('#~#')
    )
    .map((line) => `${line}\r\n`)
    .join('');
}

export function getEsiRows(rows: PayrollFileRow[], month: string): string[][] {
  const lines = rows.filter(inEsi).map((row) => {
    const days = Math.ceil(row.paidDays);
    const left = row.dateOfLeaving.startsWith(month);
    const code = left
      ? reasonCodes[row.leavingReason] ?? '2'
      : days
      ? '0'
      : '1';
    return [
      row.esiNumber,
      getEsiName(row),
      String(days),
      whole(row.esiWages),
      code,
      left ? row.dateOfLeaving.split('-').reverse().join('/') : '',
    ];
  });
  return [esiHeader, ...lines];
}

/** Employees without bank details cannot be paid by file and are left out. */
export function getBankRows(rows: PayrollFileRow[], month: string): string[][] {
  const remark = `Salary ${getMonthLabel(month)}`;
  return [
    ['Name', 'Account Number', 'IFSC', 'Amount', 'Remark'],
    ...rows
      .filter((row) => inBank(row) && hasBank(row))
      .map((row) => [
        getName(row),
        row.bankAccountNumber,
        row.ifsc,
        row.unpaid.toFixed(2),
        remark,
      ]),
  ];
}

export function getEcrProblems(rows: PayrollFileRow[]): FileProblem[] {
  return rows
    .filter((row) => inEcr(row) && !/^\d{12}$/.test(row.uan))
    .map(({ employee }) => ({
      employee,
      message: t`Enter the UAN of ${employee}.`,
    }));
}

export function getEsiProblems(rows: PayrollFileRow[]): FileProblem[] {
  const problems: FileProblem[] = [];
  for (const row of rows.filter(inEsi)) {
    const { employee } = row;
    if (!/^\d{10}$/.test(row.esiNumber)) {
      problems.push({
        employee,
        message: t`Enter the ESI number of ${employee}.`,
      });
    }
    if (!getEsiName(row)) {
      problems.push({
        employee,
        message: t`Enter the official name of ${employee} in English letters.`,
      });
    }
  }
  return problems;
}

export function getBankProblems(rows: PayrollFileRow[]): FileProblem[] {
  return rows
    .filter((row) => inBank(row) && !hasBank(row))
    .map(({ employee }) => ({
      employee,
      message: t`Enter the bank account number and IFSC of ${employee}.`,
    }));
}
