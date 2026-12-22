import { t } from 'fyo';
import {
  getMonthOptions,
  getPostedRuns,
} from 'models/regionalModels/in/payroll/data';
import { Field, OptionField } from 'schemas/types';
import { PayrollReport } from './PayrollReport';

export abstract class MonthlyPayrollReport extends PayrollReport {
  fromMonth?: string;
  toMonth?: string;

  async setDefaultFilters() {
    if (this.fromMonth && this.toMonth) {
      return;
    }
    const latest = (await getPostedRuns(this.fyo)).pop()?.month;
    this.fromMonth ||= latest;
    this.toMonth ||= latest;
  }

  getFilters(): Field[] {
    const month = (fieldname: string, label: string) =>
      ({
        fieldtype: 'AutoComplete',
        fieldname,
        label,
        placeholder: label,
        options: getMonthOptions(),
      } as OptionField);
    return [month('fromMonth', t`From Month`), month('toMonth', t`To Month`)];
  }

  getRuns() {
    return getPostedRuns(this.fyo, this.fromMonth, this.toMonth);
  }
}
