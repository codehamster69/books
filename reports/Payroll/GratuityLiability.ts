import { t } from 'fyo';
import { DateTime } from 'luxon';
import { getEmployees } from 'models/regionalModels/in/payroll/data';
import {
  getGratuityDue,
  getMonthlyWages,
} from 'models/regionalModels/in/payroll/finalDues';
import { Field } from 'schemas/types';
import { column, PayrollReport, Table } from './PayrollReport';

export class GratuityLiability extends PayrollReport {
  static get title(): string {
    return t`Gratuity Owed`;
  }

  static reportName = 'gratuity-liability';

  onDate?: string;

  setDefaultFilters() {
    this.onDate ||= DateTime.now().toISODate();
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'Date',
        fieldname: 'onDate',
        label: t`On Date`,
        placeholder: t`On Date`,
        required: true,
      },
    ];
  }

  async getTable(): Promise<Table> {
    const onDate = this.onDate!;
    const employees = (await getEmployees(this.fyo)).filter(
      ({ dateOfJoining, dateOfLeaving }) =>
        dateOfJoining &&
        dateOfJoining <= onDate &&
        (!dateOfLeaving || dateOfLeaving >= onDate)
    );
    const wages = await getMonthlyWages(
      this.fyo,
      employees,
      onDate.slice(0, 7)
    );
    const rows = employees.map(({ name, dateOfJoining }) => {
      const monthly = wages.get(name)!;
      const { years, amount, isDue } = getGratuityDue(
        monthly,
        dateOfJoining,
        onDate,
        'Resigned'
      );
      return {
        employee: name,
        joined: this.fyo.format(new Date(`${dateOfJoining}T00:00:00`), 'Date'),
        years,
        wages: monthly,
        amount,
        isDue: isDue ? t`Yes` : t`No`,
      };
    });

    return {
      columns: [
        column('employee', t`Employee`, 'Data', 1.5),
        column('joined', t`Joining Date`, 'Data'),
        column('years', t`Years Counted`, 'Float', 0.8),
        column('wages', t`Monthly Wages`),
        column('amount', t`Gratuity Earned So Far`, 'Currency', 1.3),
        column('isDue', t`Due if They Leave`, 'Data'),
      ],
      rows,
      footer: [this.getTotal(t`Total`, 'employee', rows, ['wages', 'amount'])],
    };
  }
}
