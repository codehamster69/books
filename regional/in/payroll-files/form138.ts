/**
 * Builds the quarterly salary TDS statement, Form No. 138 (the old 24Q), for
 * April to December, on the records Form 140 uses. Only salary of
 * non-government employees (section 392, code 1002 in Annexure 2). Always run
 * the file through Protean's FVU before filing.
 *
 * Not covered: January to March (its file layout, with the yearly salary
 * details, is not published), government deductors, nil statements,
 * certificates for lower deduction and correction statements.
 */
import { t } from 'fyo';
import {
  buildQuarterlyStatement,
  clean,
  ddmmyyyy,
  Form140Problem,
  Form140Statement,
  getDeductorProblems,
  getQuarterDates,
  money,
} from '../tds-rules/form140';
import { isIndividualPan, isValidPan } from '../tds-rules/index';
import format from './form138Format.json';

/**
 * Same shape as Form 140's: a challan is a TDS payment, and a deductee is an
 * employee's month, with `bill` naming the employee and `rate` unused.
 */
export type Form138Statement = Form140Statement;

export function getForm138Problems(
  statement: Form138Statement
): Form140Problem[] {
  const problems: Form140Problem[] = [];
  const add = (message: string, schemaName?: string, name?: string) =>
    problems.push({ message, schemaName, name });
  // loadForm138 has already said why there is no file for this quarter.
  if (statement.quarter === 4) {
    return problems;
  }
  if (statement.taxYear < format.firstTaxYear) {
    add(
      t`Form 138 starts with tax year 2026-27. Earlier quarters are filed as Form 24Q.`
    );
  }
  getDeductorProblems(statement, add);

  if (!statement.challans.length) {
    add(t`No salary TDS paid for this quarter, so there is nothing to file.`);
  }
  const { from, to } = getQuarterDates(statement.taxYear, statement.quarter);
  const employees = new Set<string>();
  for (const challan of statement.challans) {
    const { name } = challan;
    const atChallan = (message: string) => add(message, 'PayrollDues', name);
    if (!/^[0-9]{7}$/.test(challan.bsrCode)) {
      atChallan(t`TDS payment ${name}: BSR code needs 7 digits.`);
    }
    if (!/^[0-9]{1,5}$/.test(challan.challanNumber)) {
      atChallan(t`TDS payment ${name}: challan number needs up to 5 digits.`);
    }
    if (![challan.tax, challan.interest].every(Number.isInteger)) {
      atChallan(
        t`TDS payment ${name}: tax and interest must be in whole rupees.`
      );
    }
    if (challan.date > statement.created) {
      atChallan(t`TDS payment ${name} is dated in the future.`);
    }

    for (const deductee of challan.deductees) {
      const { bill: employee, pan, date } = deductee;
      const at = (message: string) => {
        // A split or a second month would repeat the same message.
        if (!employees.has(message)) {
          employees.add(message);
          add(message, 'Employee', employee);
        }
      };
      if (date < from || date > to) {
        at(t`${employee}: a pay run of this quarter is dated outside it.`);
      }
      if (!clean(deductee.name, 75)) {
        at(t`${employee}: name is missing.`);
      }
      if (!(deductee.amountPaid > 0)) {
        at(t`${employee}: taxable pay must be more than zero.`);
      }
      if (pan && !(isValidPan(pan) && isIndividualPan(pan))) {
        at(t`${employee}: PAN "${pan}" is not a person's PAN.`);
      }
      // Without a PAN the file says PANNOTAVBL, allowed only at 20% or more.
      if (
        !pan &&
        deductee.tax * 100 < deductee.amountPaid * format.noPanRate - 0.001
      ) {
        at(
          t`${employee}: PAN is missing. Without it tax has to be at least 20% of pay, so add the PAN on the employee.`
        );
      }
    }
  }
  return problems;
}

/** The Form 138 text file. Check getForm138Problems first. */
export function buildForm138(statement: Form138Statement): string {
  if (statement.quarter === 4) {
    throw new Error('Form 138 for January to March has no published layout');
  }
  return buildQuarterlyStatement(statement, {
    fileType: format.fileType,
    formNumber: format.formNumber,
    // Listed as not applicable, but FVU 1.2 refuses it empty (T-FV-2127).
    batch: { 49: '0' },
    detail: (deductee, challan) => ({
      8: deductee.pan ? deductee.pan.trim().toUpperCase() : 'PANNOTAVBL',
      9: clean(deductee.name, 75),
      15: deductee.sectionCode,
      18: 'Y',
      19: ddmmyyyy(deductee.date),
      20: money(deductee.amountPaid),
      24: money(deductee.tax),
      25: money(deductee.tax),
      27: ddmmyyyy(deductee.date),
      29: ddmmyyyy(challan.date),
      32: deductee.pan ? '' : format.noPanCode,
    }),
  });
}

export function getForm138FileName(statement: Form138Statement) {
  return `${statement.deductor.tan.trim().toUpperCase()}_${
    format.formNumber
  }_Q${statement.quarter}_${statement.taxYear}-${String(
    statement.taxYear + 1
  ).slice(2)}.txt`;
}
