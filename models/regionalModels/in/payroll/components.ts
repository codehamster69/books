import type { WageKind } from 'regional/in/payroll-rules';

/** Salary components every Indian company starts with. */
const row = (
  name: string,
  wageKind: WageKind,
  taxTreatment: 'Basic' | 'HRA' | 'Taxable' | 'Not Taxed',
  dependsOnDays = true
) => ({ name, type: 'Earning', wageKind, taxTreatment, dependsOnDays });

export const OVERTIME = 'Overtime';
export const BONUS = 'Bonus';
export const GRATUITY = 'Gratuity';
export const LEAVE_ENCASHMENT = 'Leave Encashment';

export const RAISE_ARREARS = 'Arrears of a Raise';

export const defaultSalaryComponents = [
  row('Basic Salary', 'Wages', 'Basic'),
  row('Dearness Allowance', 'Wages', 'Basic'),
  row('House Rent Allowance', 'Allowance', 'HRA'),
  row('Conveyance Allowance', 'Allowance', 'Taxable'),
  // The Labour Ministry's FAQs of October 2026 put it under the 50% test.
  row('Special Allowance', 'Allowance', 'Taxable'),
  row(OVERTIME, 'Allowance', 'Taxable', false),
  row('Commission', 'Allowance', 'Taxable', false),
  row('Incentive', 'Not Wages', 'Taxable', false),
  row(BONUS, 'Not Wages', 'Taxable', false),
  row('Arrears', 'Wages', 'Basic', false),
  row(RAISE_ARREARS, 'Not ESI', 'Basic', false),
  row('Reimbursement', 'Not Wages', 'Not Taxed', false),
  row(LEAVE_ENCASHMENT, 'Not Wages', 'Taxable', false),
  row(GRATUITY, 'Not Wages', 'Not Taxed', false),
];
