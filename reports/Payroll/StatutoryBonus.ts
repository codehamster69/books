import { t } from 'fyo';
import { getYearBonus } from 'models/regionalModels/in/payroll/finalDues';
import { column, Table } from './PayrollReport';
import { TaxYearPayrollReport } from './TaxYearPayrollReport';

export class StatutoryBonus extends TaxYearPayrollReport {
  static get title(): string {
    return t`Yearly Bonus`;
  }

  static reportName = 'statutory-bonus';

  async getTable(): Promise<Table> {
    const rows = await getYearBonus(this.fyo, this.startYear);
    return {
      columns: [
        column('employee', t`Employee`, 'Data', 1.5),
        column('paidDays', t`Days Paid`, 'Float'),
        column('wages', t`Wages`),
        column('bonus', t`Bonus`),
      ],
      rows,
      footer: [
        this.getTotal(t`Total`, 'employee', rows, [
          'paidDays',
          'wages',
          'bonus',
        ]),
      ],
    };
  }
}
