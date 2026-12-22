import { t } from 'fyo';
import { getLeaveBalances } from 'models/regionalModels/in/payroll/data';
import { Field } from 'schemas/types';
import { column, PayrollReport, Table } from './PayrollReport';

export class LeaveBalance extends PayrollReport {
  static get title(): string {
    return t`Leave Balance`;
  }

  static reportName = 'leave-balance';

  getFilters(): Field[] {
    return [];
  }

  async getTable(): Promise<Table> {
    const balances = await getLeaveBalances(this.fyo);
    return {
      columns: [
        column('employee', t`Employee`, 'Data', 1.5),
        column('opening', t`Opening Leave`, 'Float'),
        column('earned', t`Leave Earned`, 'Float'),
        column('taken', t`Leave Taken`, 'Float'),
        column('left', t`Leave Left`, 'Float'),
      ],
      rows: [...balances].map(([employee, balance]) => ({
        employee,
        ...balance,
      })),
    };
  }
}
