import { t } from 'fyo';
import {
  getMonthLabel,
  getPostedLines,
  getPostedPay,
} from 'models/regionalModels/in/payroll/data';
import { Field } from 'schemas/types';
import { MonthlyPayrollReport } from './MonthlyPayrollReport';
import { column, Table, Values } from './PayrollReport';

export class SalaryRegister extends MonthlyPayrollReport {
  static get title(): string {
    return t`Salary Register`;
  }

  static reportName = 'salary-register';

  employee?: string;

  getFilters(): Field[] {
    return [
      ...super.getFilters(),
      {
        fieldtype: 'Link',
        fieldname: 'employee',
        target: 'Employee',
        label: t`Employee`,
        placeholder: t`Employee`,
      },
    ];
  }

  async getTable(): Promise<Table> {
    const runs = await this.getRuns();
    const isChosen = ({ employee }: { employee: string }) =>
      !this.employee || employee === this.employee;
    const pays = (await getPostedPay(this.fyo, runs))
      .filter(isChosen)
      .sort(
        (a, b) =>
          a.month.localeCompare(b.month) || a.employee.localeCompare(b.employee)
      );
    const lines = (await getPostedLines(this.fyo, runs)).filter(
      (line) => line.type === 'Earning' && isChosen(line)
    );
    const components = [...new Set(lines.map((line) => line.component))];

    const rows = pays.map((pay) => {
      const row: Values = { ...pay, month: getMonthLabel(pay.month) };
      for (const line of lines) {
        if (line.payRun === pay.payRun && line.employee === pay.employee) {
          const key = `earning-${line.component}`;
          row[key] = Number(row[key] ?? 0) + line.amount;
        }
      }
      for (const name of components) {
        row[`earning-${name}`] ??= 0;
      }
      return row;
    });

    const deductions = [
      column('pf', t`PF`),
      column('esi', t`ESI`),
      column('professionalTax', t`Professional Tax`),
      column('lwf', t`Labour Welfare Fund`),
      column('tds', t`Income Tax (TDS)`),
      column('advance', t`Advance`),
      column('otherDeductions', t`Other Deductions`),
    ].filter(({ fieldname }) => rows.some((row) => row[fieldname]));
    const amounts = [
      ...components.map((name) => column(`earning-${name}`, name)),
      column('gross', t`Gross Pay`),
      ...deductions,
      column('net', t`Net Pay`),
    ];
    const columns = [
      column('month', t`Month`, 'Data', 1.2),
      column('employee', t`Employee`, 'Data', 1.5),
      column('paidDays', t`Days Paid`, 'Float', 0.8),
      ...amounts,
    ];
    const keys = ['paidDays', ...amounts.map((c) => c.fieldname)];
    return {
      columns,
      rows,
      footer: [this.getTotal(t`Total`, 'month', rows, keys)],
    };
  }
}
