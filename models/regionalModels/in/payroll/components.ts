/** Salary components every Indian company starts with. */
const row = (
  name: string,
  wageKind: 'Wages' | 'Allowance' | 'Not Wages',
  taxTreatment: 'Basic' | 'HRA' | 'Taxable' | 'Not Taxed',
  dependsOnDays = true
) => ({ name, type: 'Earning', wageKind, taxTreatment, dependsOnDays });

export const OVERTIME = 'Overtime';
export const BONUS = 'Bonus';
export const GRATUITY = 'Gratuity';
export const LEAVE_ENCASHMENT = 'Leave Encashment';

export const defaultSalaryComponents = [
  row('Basic Salary', 'Wages', 'Basic'),
  row('Dearness Allowance', 'Wages', 'Basic'),
  row('House Rent Allowance', 'Allowance', 'HRA'),
  row('Conveyance Allowance', 'Allowance', 'Taxable'),
  // Not in the list of s.2(88) exclusions, so it counts as wages.
  row('Special Allowance', 'Wages', 'Taxable'),
  row(OVERTIME, 'Allowance', 'Taxable', false),
  row('Commission', 'Allowance', 'Taxable', false),
  row('Incentive', 'Not Wages', 'Taxable', false),
  row(BONUS, 'Not Wages', 'Taxable', false),
  row('Arrears', 'Wages', 'Basic', false),
  row('Reimbursement', 'Not Wages', 'Not Taxed', false),
  row(LEAVE_ENCASHMENT, 'Not Wages', 'Taxable', false),
  row(GRATUITY, 'Not Wages', 'Not Taxed', false),
];
