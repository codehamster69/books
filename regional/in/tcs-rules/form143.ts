/**
 * Builds the quarterly TCS statement, Form No. 143 (the old 27EQ), as the
 * "^"-delimited text file that Protean's File Validation Utility (FVU)
 * checks and turns into the upload.
 *
 * The file header, batch header and challan records have the same layout
 * as Form 140, so they come from the TDS builder; only the collectee
 * records differ. Always run the file through FVU before filing: it is the
 * authority, this is not.
 *
 * Not covered: government collectors, non-resident buyers, lower or nil
 * collection certificates and correction statements.
 */
import tdsFormat from '../tds-rules/form140Format.json';
import type { Form140Problem, Form140Statement } from '../tds-rules/form140';
import {
  buildQuarterlyStatement,
  clean,
  ddmmyyyy,
  getQuarterDates,
  money,
  personProblems,
} from '../tds-rules/form140';
import { isIndividualPan, isValidPan, isValidTan } from '../tds-rules/index';
import format from './form143Format.json';

export type Form143Statement = Form140Statement;
export type Form143Problem = Form140Problem;

/** Annexure 8 collectee code from the fourth letter of the PAN */
export function getCollecteeCode(pan: string): string {
  const codes = format.collecteeCodes as Record<string, string>;
  if (!isValidPan(pan)) {
    return format.otherCollecteeCode;
  }
  return codes[pan.trim().toUpperCase()[3]] ?? format.otherCollecteeCode;
}

/** Everything that would make FVU reject the file, in plain words. */
export function getForm143Problems(
  statement: Form143Statement
): Form143Problem[] {
  const problems: Form143Problem[] = [];
  const add = (message: string, schemaName?: string, name?: string) =>
    problems.push({ message, schemaName, name });
  const collector = statement.deductor;
  const settings = 'Accounting Settings';

  if (statement.taxYear < format.firstTaxYear) {
    add(
      `Form 143 starts with tax year ${format.firstTaxYear}-${
        (format.firstTaxYear + 1) % 100
      }. Earlier quarters are filed as Form 27EQ.`
    );
  }
  if (!isValidTan(collector.tan)) {
    add(`TAN "${collector.tan}" is not valid. Set it in ${settings}.`);
  }
  if (!(collector.deductorType in tdsFormat.deductorTypes)) {
    add(`Choose the deductor (collector) type in ${settings}.`);
  } else if (
    tdsFormat.governmentDeductorTypes.includes(collector.deductorType)
  ) {
    add(
      'Government collectors need AIN and ministry details, which Ledra does not file yet.'
    );
  }
  for (const message of personProblems(collector, 'Company', settings)) {
    add(message);
  }
  for (const message of personProblems(
    collector.responsible,
    'Person responsible',
    settings
  )) {
    add(message);
  }
  if (
    isValidPan(collector.responsible.pan) &&
    !isIndividualPan(collector.responsible.pan)
  ) {
    add(
      `Person responsible: PAN "${collector.responsible.pan}" must be a person's own PAN (fourth letter P), not the company's.`
    );
  }
  if (!clean(collector.responsible.designation, 20)) {
    add(`Person responsible: designation is missing (${settings})`);
  }
  if (statement.previousToken && !/^[0-9]{15}$/.test(statement.previousToken)) {
    add('The previous statement token number has 15 digits.');
  }

  const collectees = statement.challans.flatMap((challan) => challan.deductees);
  if (!collectees.length) {
    add('No TCS deposited for this quarter, so there is nothing to file.');
  }
  const { from, to } = getQuarterDates(statement.taxYear, statement.quarter);
  for (const challan of statement.challans) {
    const atChallan = (message: string) =>
      add(`Challan ${challan.name}: ${message}`, 'TcsChallan', challan.name);
    if (!/^[0-9]{7}$/.test(challan.bsrCode)) {
      atChallan('BSR code needs 7 digits');
    }
    if (!/^[0-9]{1,5}$/.test(challan.challanNumber)) {
      atChallan('challan serial number needs up to 5 digits');
    }
    for (const [label, value] of [
      ['tax', challan.tax],
      ['interest', challan.interest],
      ['fee', challan.fee],
    ] as const) {
      if (!Number.isInteger(value) || value < 0) {
        atChallan(`${label} must be whole rupees`);
      }
    }
    if (challan.date > statement.created) {
      atChallan('is dated in the future');
    }
    if (!challan.deductees.length) {
      atChallan(
        'returns cancel every bill it pays, so it has nothing to report'
      );
    }
    for (const collectee of challan.deductees) {
      const at = (message: string) =>
        add(
          `Bill ${collectee.bill}: ${message}`,
          'SalesInvoice',
          collectee.bill
        );
      if (collectee.date < from || collectee.date > to) {
        at('is not in this quarter');
      }
      if (!clean(collectee.name, 75)) {
        at('buyer name is missing');
      }
      if (!/^[0-9]{4}$/.test(collectee.sectionCode)) {
        at('has no Form 143 collection code');
      }
      if (!(collectee.amountPaid > 0)) {
        at('amount received must be more than zero');
      }
      if (collectee.pan && !isValidPan(collectee.pan)) {
        at(`buyer PAN "${collectee.pan}" is not valid`);
      }
    }
  }
  // FVU 1.2 rejects a Form 143 where fewer than 85% of the collectee rows
  // have a valid PAN (T-FV-4276).
  const rows = statement.challans.flatMap((c) => c.deductees);
  const withPan = rows.filter((c) => isValidPan(c.pan)).length;
  if (rows.length && withPan < 0.85 * rows.length) {
    add(
      `Only ${withPan} of ${rows.length} buyers have a PAN. The return is refused when fewer than 85% do: add the missing PANs.`
    );
  }
  return problems;
}

/** The Form 143 text file. Check getForm143Problems first. */
export function buildForm143(statement: Form143Statement): string {
  return buildQuarterlyStatement(statement, {
    fileType: format.fileType,
    formNumber: format.formNumber,
    detail: (collectee) => {
      const hasPan = isValidPan(collectee.pan);
      return {
        8: hasPan ? collectee.pan.trim().toUpperCase() : 'PANNOTAVBL',
        9: clean(collectee.name, 75),
        11: 'N',
        12: getCollecteeCode(collectee.pan),
        14: 'N',
        15: collectee.sectionCode,
        18: 'Y',
        19: ddmmyyyy(collectee.date),
        20: money(collectee.amountPaid),
        24: money(collectee.tax),
        25: money(collectee.tax),
        27: collectee.tax > 0 ? ddmmyyyy(collectee.date) : '',
        28: collectee.rate.toFixed(4),
        32: hasPan ? '' : format.remarks.noPan,
      };
    },
  });
}

export function getForm143FileName(statement: Form143Statement) {
  return `${statement.deductor.tan.trim().toUpperCase()}_${
    format.formNumber
  }_Q${statement.quarter}_${statement.taxYear}-${String(
    statement.taxYear + 1
  ).slice(2)}.txt`;
}
