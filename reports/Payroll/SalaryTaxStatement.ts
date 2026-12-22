import { t } from 'fyo';
import {
  getDeclarations,
  getEmployees,
  getPostedPay,
  getPostedRuns,
  getTaxYearMonths,
} from 'models/regionalModels/in/payroll/data';
import { column, Table } from './PayrollReport';
import { TaxYearPayrollReport } from './TaxYearPayrollReport';

export class SalaryTaxStatement extends TaxYearPayrollReport {
  static get title(): string {
    return t`Salary Tax Statement`;
  }

  static reportName = 'salary-tax-statement';

  async getTable(): Promise<Table> {
    const runs = await getPostedRuns(
      this.fyo,
      ...getTaxYearMonths(this.startYear)
    );
    const pays = await getPostedPay(this.fyo, runs);
    const declarations = await getDeclarations(this.fyo, this.startYear);
    const rows = (await getEmployees(this.fyo)).flatMap(({ name, pan }) => {
      const own = pays.filter((pay) => pay.employee === name);
      const declared = declarations.get(name);
      const earlierSalary = declared?.earlierSalary ?? 0;
      const earlierTax = declared?.earlierTax ?? 0;
      if (!own.length && !earlierSalary && !earlierTax) {
        return [];
      }
      return [
        {
          employee: name,
          pan,
          regime: declared?.regime === 'Old' ? t`Old` : t`New`,
          taxable: own.reduce((total, pay) => total + pay.taxable, 0),
          tds: own.reduce((total, pay) => total + pay.tds, 0),
          earlierSalary,
          earlierTax,
        },
      ];
    });
    const amounts = [
      column('taxable', t`Taxable Pay`),
      column('tds', t`Tax Deducted`),
      column('earlierSalary', t`Salary from Earlier Job`),
      column('earlierTax', t`Tax Cut by Earlier Job`),
    ];
    const keys = amounts.map((c) => c.fieldname);

    return {
      columns: [
        column('employee', t`Employee`, 'Data', 1.5),
        column('pan', t`PAN`, 'Data'),
        column('regime', t`Tax Regime`, 'Data', 0.8),
        ...amounts,
      ],
      rows,
      footer: [this.getTotal(t`Total`, 'employee', rows, keys)],
    };
  }
}
