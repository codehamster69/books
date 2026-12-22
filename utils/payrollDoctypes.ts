/**
 * Records that show what people earn. Only Admins, Accountants and custom
 * roles that may write pay runs can read or change them.
 */
export const payrollDoctypes = [
  'Employee',
  'EmployeeSalaryItem',
  'EmployeeAdvance',
  'PayRun',
  'PayRunEmployee',
  'PayRunAdjustment',
  'PayRunLine',
  'PayrollDues',
  'SalaryComponent',
  'SalaryPayment',
  'SalaryPaymentItem',
  'TaxDeclaration',
];

export const isPayrollDoctype = (schemaName: string) =>
  payrollDoctypes.includes(schemaName);

/** A custom role that may write pay runs may use the rest of payroll too. */
export function getImpliedDoctypes(doctype: string): string[] {
  if (doctype === 'PayRun') {
    return payrollDoctypes;
  }
  return doctype === 'Party' ? ['Party', 'Address'] : [doctype];
}
