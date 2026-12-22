import { t } from 'fyo';
import { DateTime } from 'luxon';
import {
  getTaxYearLabel,
  getTaxYearOptions,
} from 'models/regionalModels/in/payroll/data';
import { getMonthDates } from 'regional/in/payroll-rules';
import { Field } from 'schemas/types';
import { PayrollReport } from './PayrollReport';

export abstract class TaxYearPayrollReport extends PayrollReport {
  taxYear?: string;

  setDefaultFilters() {
    const month = DateTime.now().toFormat('yyyy-MM');
    this.taxYear ||= getTaxYearLabel(getMonthDates(month).taxYear);
  }

  getFilters(): Field[] {
    return [
      {
        fieldtype: 'AutoComplete',
        fieldname: 'taxYear',
        label: t`Tax Year`,
        placeholder: t`Tax Year`,
        options: getTaxYearOptions(),
      },
    ];
  }

  /** 2026 for '2026-27' */
  get startYear(): number {
    return Number(this.taxYear!.slice(0, 4));
  }
}
