import { t } from 'fyo';
import { getPostedPay } from 'models/regionalModels/in/payroll/data';
import { MonthlyPayrollReport } from './MonthlyPayrollReport';
import { column, Table, Values } from './PayrollReport';

export class EmployerCost extends MonthlyPayrollReport {
  static get title(): string {
    return t`Employer Cost`;
  }

  static reportName = 'employer-cost';

  async getTable(): Promise<Table> {
    const runs = await this.getRuns();
    const pays = await getPostedPay(this.fyo, runs);
    const keys = ['gross', 'pf', 'esi', 'lwf', 'cost'];
    const employees = [...new Set(pays.map((pay) => pay.employee))].sort();
    const rows = employees.map((employee) => {
      const months: Values[] = pays
        .filter((pay) => pay.employee === employee)
        .map((pay) => {
          const pf = pay.pfEmployer + pay.pfPension;
          const { gross, esiEmployer: esi, lwfEmployer: lwf } = pay;
          return { gross, pf, esi, lwf, cost: gross + pf + esi + lwf };
        });
      return this.getTotal(employee, 'employee', months, keys);
    });
    const charges: Values = {
      employee: t`PF insurance and admin charges`,
      cost: runs.reduce((total, run) => total + run.pfCharges, 0),
    };

    const lwfTotal = runs.reduce((total, run) => total + run.lwfCharges, 0);
    const extra: Values[] = lwfTotal
      ? [
          {
            employee: t`Added to reach the welfare fund minimum`,
            lwf: lwfTotal,
            cost: lwfTotal,
          },
        ]
      : [];

    return {
      columns: [
        column('employee', t`Employee`, 'Data', 1.8),
        column('gross', t`Gross Pay`),
        column('pf', t`Employer PF`),
        column('esi', t`Employer ESI`),
        column('lwf', t`Employer LWF`),
        column('cost', t`Total Cost`),
      ],
      rows,
      footer: [
        charges,
        ...extra,
        this.getTotal(t`Total`, 'employee', [...rows, charges, ...extra], keys),
      ],
    };
  }

  getRow(values: Values, bold: boolean) {
    // The charges are more cost lines, not a total.
    const isCharges = [
      t`PF insurance and admin charges`,
      t`Added to reach the welfare fund minimum`,
    ].includes(String(values.employee));
    return super.getRow(values, bold && !isCharges);
  }
}
