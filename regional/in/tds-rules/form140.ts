/**
 * Builds the quarterly TDS statement for payments to residents other than
 * salary, Form No. 140 (the old 26Q), as the "^"-delimited text file that
 * Protean's File Validation Utility (FVU) checks and turns into the upload.
 *
 * The layout follows Protean's file format for Form No. 140, Q1 to Q4,
 * version 1.2 (tax year 2026-27 onwards); constants and code tables are in
 * form140.json so a format update is mostly a data change. Always run the
 * file through FVU before filing: it is the authority, this is not.
 *
 * Not covered: government deductors (they need AIN, ministry and book
 * entry details), nil statements, lower-deduction certificates and
 * correction statements.
 */
import format from './form140Format.json';
import { isIndividualPan, isValidPan, isValidTan } from './index';

export interface Form140Address {
  /** Free text lines, split into the format's 25-character slots */
  lines: string[];
  city: string;
  /** State name as stored on the address, e.g. "Karnataka" */
  state: string;
  pincode: string;
}

export interface Form140Person {
  name: string;
  pan: string;
  address: Form140Address;
  email: string;
  phone: string;
}

export interface Form140Deductor extends Form140Person {
  tan: string;
  gstin: string;
  /** Annexure 4 code, e.g. K for a company */
  deductorType: string;
  responsible: Form140Person & { designation: string };
}

export interface Form140Deductee {
  /** The bill this comes from, to point the user at it */
  bill: string;
  pan: string;
  name: string;
  /** Annexure 2 section code, e.g. 1024 */
  sectionCode: string;
  /** `YYYY-MM-DD` the amount was paid or credited */
  date: string;
  amountPaid: number;
  tax: number;
  /** Percent */
  rate: number;
}

export interface Form140Challan {
  name: string;
  /** `YYYY-MM-DD` */
  date: string;
  bsrCode: string;
  challanNumber: string;
  tax: number;
  interest: number;
  fee: number;
  deductees: Form140Deductee[];
}

export interface Form140Statement {
  /** First year of the tax year, e.g. 2026 for 2026-27 */
  taxYear: number;
  quarter: 1 | 2 | 3 | 4;
  /** `YYYY-MM-DD` the file is made */
  created: string;
  /** Token number of the previous regular Form 140 statement, if any */
  previousToken: string;
  deductor: Form140Deductor;
  challans: Form140Challan[];
}

export interface Form140Problem {
  message: string;
  /** Document to open to fix it, when there is one */
  schemaName?: string;
  name?: string;
}

const emailPattern = /^[^\s@^]+@[^\s@^]+\.[^\s@^]+$/;

/** `YYYY-MM-DD` first and last day of a quarter of a tax year */
export function getQuarterDates(taxYear: number, quarter: number) {
  const startMonth = 4 + (quarter - 1) * 3;
  const year = startMonth > 12 ? taxYear + 1 : taxYear;
  const month = ((startMonth - 1) % 12) + 1;
  const pad = (value: number) => String(value).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  return {
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month + 2)}-${pad(lastDay)}`,
  };
}

/** Annexure 1 code for a state name, or '' */
export function getStateCode(state: string): string {
  const codes = format.stateCodes as Record<string, string>;
  const wanted = state.trim().toLowerCase();
  const key = Object.keys(codes).find((name) => name.toLowerCase() === wanted);
  return key ? codes[key] : '';
}

/** Printable ASCII without the delimiter, squeezed and cut to size. */
export function clean(value: string, size: number): string {
  return value
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\^/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, size)
    .trim();
}

/** Address text in up to four 25-character slots, split at spaces. */
export function splitAddress(lines: string[]): string[] {
  const words = clean(lines.join(' '), 1000).split(' ').filter(Boolean);
  const slots: string[] = [];
  let current = '';
  for (const word of words) {
    const piece = word.slice(0, 25);
    if (!current) {
      current = piece;
    } else if (current.length + 1 + piece.length <= 25) {
      current += ' ' + piece;
    } else {
      slots.push(current);
      current = piece;
    }
  }
  if (current) {
    slots.push(current);
  }
  return [0, 1, 2, 3].map((i) => slots[i] ?? '');
}

export const ddmmyyyy = (date: string) =>
  `${date.slice(8, 10)}${date.slice(5, 7)}${date.slice(0, 4)}`;
export const money = (value: number) =>
  (Math.round(value * 100) / 100).toFixed(2);
const sum = (values: number[]) =>
  Math.round(values.reduce((total, value) => total + value * 100, 0)) / 100;
const digits = (value: string) => value.replace(/\D/g, '');

/** A mobile or landline number without +91 or a leading 0 */
function localPhone(phone: string) {
  let number = digits(phone);
  if (number.length > 10 && number.startsWith('91')) {
    number = number.slice(2);
  }
  return number.replace(/^0+/, '');
}

export function personProblems(
  person: Form140Person,
  who: string,
  where: string
): string[] {
  const problems: string[] = [];
  if (!clean(person.name, 75)) {
    problems.push(`${who}: name is missing (${where})`);
  }
  if (!isValidPan(person.pan)) {
    problems.push(`${who}: PAN "${person.pan}" is not valid (${where})`);
  }
  if (!splitAddress(person.address.lines)[0]) {
    problems.push(`${who}: address is missing`);
  }
  if (!getStateCode(person.address.state)) {
    problems.push(
      `${who}: state "${person.address.state}" is not an Indian state`
    );
  }
  if (!/^[1-9][0-9]{5}$/.test(person.address.pincode.trim())) {
    problems.push(`${who}: PIN code "${person.address.pincode}" is not valid`);
  }
  if (!emailPattern.test(person.email.trim())) {
    problems.push(`${who}: email "${person.email}" is not valid`);
  }
  if (!/^[1-9][0-9]{9}$/.test(localPhone(person.phone))) {
    problems.push(`${who}: phone "${person.phone}" needs 10 digits`);
  }
  return problems;
}

/** What is missing about the company, whoever signs, and the last token. */
export function getDeductorProblems(
  statement: Form140Statement,
  add: (message: string) => void
) {
  const { deductor } = statement;
  const settings = 'Accounting Settings';

  if (!isValidTan(deductor.tan)) {
    add(`TAN "${deductor.tan}" is not valid. Set it in ${settings}.`);
  }
  if (!(deductor.deductorType in format.deductorTypes)) {
    add(`Choose the deductor type in ${settings}.`);
  } else if (format.governmentDeductorTypes.includes(deductor.deductorType)) {
    add(
      'Government deductors need AIN and ministry details, which Ledra does not file yet.'
    );
  }
  for (const message of personProblems(deductor, 'Company', settings)) {
    add(message);
  }
  for (const message of personProblems(
    deductor.responsible,
    'Person responsible',
    settings
  )) {
    add(message);
  }
  if (
    isValidPan(deductor.responsible.pan) &&
    !isIndividualPan(deductor.responsible.pan)
  ) {
    add(
      `Person responsible: PAN "${deductor.responsible.pan}" must be a person's own PAN (fourth letter P), not the company's.`
    );
  }
  if (!clean(deductor.responsible.designation, 20)) {
    add(`Person responsible: designation is missing (${settings})`);
  }
  if (statement.previousToken && !/^[0-9]{15}$/.test(statement.previousToken)) {
    add('The previous statement token number has 15 digits.');
  }
}

/** Everything that would make FVU reject the file, in plain words. */
export function getForm140Problems(
  statement: Form140Statement
): Form140Problem[] {
  const problems: Form140Problem[] = [];
  const add = (message: string, schemaName?: string, name?: string) =>
    problems.push({ message, schemaName, name });
  if (statement.taxYear < format.firstTaxYear) {
    add(
      `Form 140 starts with tax year ${format.firstTaxYear}-${
        (format.firstTaxYear + 1) % 100
      }. Earlier quarters are filed as Form 26Q.`
    );
  }
  getDeductorProblems(statement, add);

  const deductees = statement.challans.flatMap((challan) => challan.deductees);
  if (!deductees.length) {
    add('No TDS deposited for this quarter, so there is nothing to file.');
  }
  const { from, to } = getQuarterDates(statement.taxYear, statement.quarter);
  for (const challan of statement.challans) {
    if (!/^[0-9]{7}$/.test(challan.bsrCode)) {
      add(
        `Challan ${challan.name}: BSR code needs 7 digits`,
        'TdsChallan',
        challan.name
      );
    }
    if (!/^[0-9]{1,5}$/.test(challan.challanNumber)) {
      add(
        `Challan ${challan.name}: challan serial number needs up to 5 digits`,
        'TdsChallan',
        challan.name
      );
    }
    for (const [label, value] of [
      ['tax', challan.tax],
      ['interest', challan.interest],
      ['fee', challan.fee],
    ] as const) {
      if (!Number.isInteger(value) || value < 0) {
        add(
          `Challan ${challan.name}: ${label} must be whole rupees`,
          'TdsChallan',
          challan.name
        );
      }
    }
    if (challan.date > statement.created) {
      add(
        `Challan ${challan.name} is dated in the future`,
        'TdsChallan',
        challan.name
      );
    }
    for (const deductee of challan.deductees) {
      const at = (message: string) =>
        add(
          `Bill ${deductee.bill}: ${message}`,
          'PurchaseInvoice',
          deductee.bill
        );
      if (deductee.date < from || deductee.date > to) {
        at('is not in this quarter');
      }
      if (!clean(deductee.name, 75)) {
        at('supplier name is missing');
      }
      if (!/^[0-9]{4}$/.test(deductee.sectionCode)) {
        at('has no Form 140 section code');
      }
      if (!(deductee.amountPaid > 0)) {
        at('amount paid must be more than zero');
      }
      if (deductee.pan && !isValidPan(deductee.pan)) {
        at(`supplier PAN "${deductee.pan}" is not valid`);
      }
    }
  }
  return problems;
}

/**
 * The header, batch and challan records shared by the quarterly TDS and TCS
 * statements (Form 140 and Form 143 have the same layout for these), with
 * each challan followed by the detail records `detail` gives for it.
 */
export function buildQuarterlyStatement(
  statement: Form140Statement,
  options: {
    fileType: string;
    formNumber: string;
    /** Batch header fields only this form fills */
    batch?: Record<number, string>;
    detail: (
      deductee: Form140Deductee,
      challan: Form140Challan
    ) => Record<number, string>;
  }
): string {
  const { deductor } = statement;
  const responsible = deductor.responsible;
  const lines: string[][] = [];
  const counts = format.fieldCounts;
  const record = (
    type: keyof typeof counts,
    fields: Record<number, string>
  ) => {
    const row = Array.from(
      { length: counts[type] },
      (_, i) => fields[i + 1] ?? ''
    );
    row[0] = String(lines.length + 1);
    row[1] = type;
    lines.push(row);
  };
  const address = (person: Form140Person) => {
    const slots = splitAddress(person.address.lines);
    return {
      lines: slots,
      district: clean(person.address.city, 25),
      state: getStateCode(person.address.state),
      pincode: person.address.pincode.trim(),
    };
  };

  record('FH', {
    3: options.fileType,
    4: 'R',
    5: ddmmyyyy(statement.created),
    6: '1',
    7: 'D',
    8: deductor.tan.trim().toUpperCase(),
    9: '1',
    10: 'Ledra',
  });

  const depositTotal = sum(
    statement.challans.map((c) => c.tax + c.interest + c.fee)
  );
  const own = address(deductor);
  const theirs = address(responsible);
  const filedBefore = !!statement.previousToken;
  record('BH', {
    3: '1',
    4: String(statement.challans.length),
    5: options.formNumber,
    9: filedBefore ? statement.previousToken : '',
    13: deductor.tan.trim().toUpperCase(),
    15: deductor.pan.trim().toUpperCase(),
    16: `${statement.taxYear + 1}${String(statement.taxYear + 2).slice(2)}`,
    17: `${statement.taxYear}${String(statement.taxYear + 1).slice(2)}`,
    18: `Q${statement.quarter}`,
    19: clean(deductor.name, 75),
    20: 'INDIA',
    21: own.lines[0],
    22: own.lines[1],
    23: own.lines[2],
    24: own.lines[3],
    25: own.district,
    26: own.state,
    27: own.pincode,
    28: deductor.email.trim(),
    29: '91',
    30: localPhone(deductor.phone),
    32: deductor.deductorType,
    33: clean(responsible.name, 75),
    34: clean(responsible.designation, 20),
    35: theirs.lines[0],
    36: theirs.lines[1],
    37: theirs.lines[2],
    38: theirs.lines[3],
    39: theirs.district,
    40: theirs.state,
    41: theirs.pincode,
    42: responsible.email.trim(),
    43: 'INDIA',
    44: '91',
    45: localPhone(responsible.phone),
    47: money(depositTotal),
    52: filedBefore ? 'Y' : 'N',
    59: responsible.pan.trim().toUpperCase(),
    69: deductor.gstin.trim().toUpperCase(),
    ...options.batch,
  });

  statement.challans.forEach((challan, index) => {
    const taxes = challan.deductees.map((d) => d.tax);
    record('CD', {
      3: '1',
      4: String(index + 1),
      5: String(challan.deductees.length),
      6: 'N',
      8: money(challan.tax),
      9: money(challan.interest),
      10: money(challan.fee),
      11: money(0),
      12: money(challan.tax + challan.interest + challan.fee),
      13: 'C',
      15: challan.bsrCode,
      17: challan.challanNumber.replace(/^0+(?=\d)/, ''),
      19: ddmmyyyy(challan.date),
      21: money(sum(taxes)),
      22: money(sum(taxes)),
      23: format.minorHead,
      24: money(challan.interest),
      25: money(0),
    });
    challan.deductees.forEach((deductee, number) => {
      record('DD', {
        ...options.detail(deductee, challan),
        3: '1',
        4: String(number + 1),
        5: String(index + 1),
        6: 'O',
      });
    });
  });

  return lines.map((row) => row.join('^') + '\r\n').join('');
}

/** The Form 140 text file. Check getForm140Problems first. */
export function buildForm140(statement: Form140Statement): string {
  return buildQuarterlyStatement(statement, {
    fileType: format.fileType,
    formNumber: format.formNumber,
    detail: (deductee) => {
      const hasPan = isValidPan(deductee.pan);
      return {
        8: hasPan ? deductee.pan.trim().toUpperCase() : 'PANNOTAVBL',
        9: clean(deductee.name, 75),
        15: deductee.sectionCode,
        18: 'Y',
        19: ddmmyyyy(deductee.date),
        20: money(deductee.amountPaid),
        24: money(deductee.tax),
        25: money(deductee.tax),
        27: deductee.tax > 0 ? ddmmyyyy(deductee.date) : '',
        28: deductee.rate.toFixed(4),
        32: hasPan ? '' : format.remarks.noPan,
      };
    },
  });
}

export function getForm140FileName(statement: Form140Statement) {
  return `${statement.deductor.tan.trim().toUpperCase()}_${
    format.formNumber
  }_Q${statement.quarter}_${statement.taxYear}-${String(
    statement.taxYear + 1
  ).slice(2)}.txt`;
}
