/**
 * The user's choice on each IMS record, what the IMS Offline Tool v2.0 allows
 * for it, and the upload file, written as the tool's createJsonFile writes it:
 * only records whose action, remarks or ITC reduction changed.
 */
import { t } from 'fyo';
import { unitsFromDecimal } from 'utils/exactMoney';
import {
  amount,
  HeadAmounts,
  hasItcInputs,
  ImsAction,
  ImsRecord,
  ImsSection,
  imsSections,
  Json,
  TaxHead,
  taxHeads,
  text,
} from './parseIms';

export const remarksLimit = 250;

export interface ImsChoice {
  action: ImsAction;
  remarks: string;
  /** Whether ITC is to be reduced; empty where the tool has "NA" */
  itcReduce: '' | 'Y' | 'N';
  /** Amounts to reduce; empty means not declared */
  declared: HeadAmounts;
}

const none = (): HeadAmounts => ({ igst: '', cgst: '', sgst: '', cess: '' });
const units = (value: string) => unitsFromDecimal(value || '0');

export function takesItcInputs(record: ImsRecord, action: ImsAction) {
  return action === 'A' && hasItcInputs(record.section) && !record.itcBlocked;
}

/** Tax heads an ITC reduction may be declared for. */
export function declarableHeads(record: ImsRecord): TaxHead[] {
  const has = (head: TaxHead) => units(record[head]) > 0n;
  return taxHeads.filter((head) =>
    head === 'cgst' || head === 'sgst' ? has('cgst') && has('sgst') : has(head)
  );
}

/** The choice as the tool shows it right after importing the file. */
export function initialChoice(record: ImsRecord): ImsChoice {
  const { action, raw } = record;
  const noRemarks = hasItcInputs(record.section)
    ? action === 'N'
    : action === 'N' || action === 'A';
  const answer = text(raw.itc_red_req).toUpperCase();
  const choice: ImsChoice = {
    action,
    remarks: noRemarks ? '' : record.remarks,
    itcReduce: '',
    declared: none(),
  };
  if (takesItcInputs(record, action) && /^(Y|YES|N|NO)$/.test(answer)) {
    choice.itcReduce = answer.startsWith('Y') ? 'Y' : 'N';
  }
  if (choice.itcReduce === 'Y') {
    for (const head of declarableHeads(record)) {
      const value = text(raw[`decl_${head}`]);
      if (value && !value.startsWith('-')) {
        choice.declared[head] = amount(value);
      }
    }
  }
  return choice;
}

export function canChoose(record: ImsRecord, action: ImsAction) {
  return action !== 'P' || !record.pendingBlocked;
}

/** A new choice with another action, or undefined if it is not allowed. */
export function withAction(
  record: ImsRecord,
  choice: ImsChoice,
  action: ImsAction
): ImsChoice | undefined {
  if (!canChoose(record, action)) {
    return undefined;
  }
  if (action === choice.action) {
    return choice;
  }
  const original = initialChoice(record);
  if (action === original.action) {
    return original;
  }
  return {
    action,
    remarks: action === 'R' || action === 'P' ? choice.remarks : '',
    // The tool starts an accepted record at "Yes".
    itcReduce: takesItcInputs(record, action) ? 'Y' : '',
    declared: none(),
  };
}

export function isChanged(record: ImsRecord, choice: ImsChoice) {
  const original = initialChoice(record);
  return (
    choice.action !== original.action ||
    cleanRemarks(choice.remarks) !== cleanRemarks(original.remarks) ||
    choice.itcReduce !== original.itcReduce ||
    taxHeads.some((h) => choice.declared[h] !== original.declared[h])
  );
}

/** One line; the tool treats a blank or "NA" as no remarks. */
function cleanRemarks(remarks: string) {
  const line = remarks.replace(/[\r\n\t]+/g, ' ').trim();
  return line.toUpperCase() === 'NA' ? '' : line;
}

export function canHaveRemarks(record: ImsRecord, choice: ImsChoice) {
  if (record.remarksBlocked || choice.action === 'N') {
    return false;
  }
  if (choice.action !== 'A') {
    return true;
  }
  return (
    choice.itcReduce === 'N' ||
    (choice.itcReduce === 'Y' && taxHeads.some((h) => choice.declared[h]))
  );
}

function declaredProblem(record: ImsRecord, declared: HeadAmounts) {
  const allowed = declarableHeads(record);
  const entered = taxHeads.filter((h) => declared[h] !== '');
  if (entered.some((h) => !/^\d{1,11}(\.\d{1,2})?$/.test(declared[h]))) {
    return t`Amounts to reduce must be positive, with at most two decimals.`;
  }
  if (entered.some((h) => !allowed.includes(h))) {
    return t`An amount is entered for a tax this document does not have.`;
  }
  if (entered.some((h) => units(declared[h]) > units(record[h]))) {
    return t`The amount to reduce cannot be more than the tax on the document.`;
  }
  if (!entered.length) {
    return null;
  }
  const cgstSgst = allowed.includes('cgst');
  if (cgstSgst && units(declared.cgst) !== units(declared.sgst)) {
    return t`Central tax and state tax to reduce must be the same.`;
  }
  if (entered.length !== allowed.length) {
    return t`Enter an amount (it can be 0) for every tax on this document, or leave them all empty.`;
  }
  if (entered.every((h) => units(declared[h]) === 0n)) {
    return t`Enter more than 0 for at least one tax, or leave them all empty.`;
  }
  return null;
}

/** Why the tool would refuse this choice, or null. */
export function choiceProblem(record: ImsRecord, choice: ImsChoice) {
  const remarks = cleanRemarks(choice.remarks);
  if (!canChoose(record, choice.action)) {
    return t`The portal does not allow keeping this record pending.`;
  }
  if (takesItcInputs(record, choice.action)) {
    if (!choice.itcReduce) {
      return t`Say whether input tax credit is to be reduced.`;
    }
  } else if (choice.itcReduce) {
    return t`ITC reduction does not apply to this record.`;
  }
  if (choice.itcReduce === 'Y') {
    const problem = declaredProblem(record, choice.declared);
    if (problem) {
      return problem;
    }
  } else if (taxHeads.some((h) => choice.declared[h])) {
    return t`Amounts to reduce apply only when input tax credit is to be reduced.`;
  }
  if (remarks.length > remarksLimit) {
    return t`Remarks can have at most 250 characters.`;
  }
  if (remarks && !canHaveRemarks(record, choice)) {
    return t`Remarks are not allowed for this choice.`;
  }
  const declared = taxHeads.some((h) => choice.declared[h]);
  if (!remarks && choice.action === 'A') {
    if (choice.itcReduce === 'N') {
      return t`Remarks are required when input tax credit is not to be reduced.`;
    }
    if (declared) {
      return t`Remarks are required when you enter amounts to reduce.`;
    }
  }
  return null;
}

/** The record with the tool's keys, in the tool's order. */
function toJson(record: ImsRecord, choice: ImsChoice): Json {
  const { raw, section } = record;
  const isNote = /dn|cn/.test(section);
  const json: Json = {};
  const string = (key: string) => (json[key] = text(raw[key]));
  const date = (key: string) =>
    (json[key] = text(raw[key]).replace(/\//g, '-'));
  const money = (key: string) => (json[key] = Number(amount(raw[key])));
  const flag = (key: string) => (json[key] = text(raw[key]).toUpperCase());

  if (record.amendment) {
    string(isNote ? 'ont_num' : 'oinum');
    date(isNote ? 'ont_dt' : 'oidt');
  }
  json.stin = text(raw.stin) || 'NA';
  string(isNote ? 'nt_num' : 'inum');
  if (!section.startsWith('eco')) {
    string('inv_typ');
  }
  date(isNote ? 'nt_dt' : 'idt');
  money('val');
  json.action = choice.action;
  string('pos');
  ['txval', 'iamt', 'camt', 'samt', 'cess'].forEach(money);

  if (choice.itcReduce) {
    json.itcRedReq = choice.itcReduce;
  }
  // CGST and SGST are always equal here, so their order cannot matter (the
  // tool writes the two from swapped columns for some sections).
  for (const [head, key] of [
    ['igst', 'declIgst'],
    ['cgst', 'declCgst'],
    ['sgst', 'declSgst'],
    ['cess', 'declCess'],
  ] as const) {
    if (choice.declared[head]) {
      json[key] = Number(choice.declared[head]);
    }
  }
  const remarks = cleanRemarks(choice.remarks);
  if (remarks) {
    json.remarks = remarks;
  }

  ['srcform', 'rtnprd', 'srcfilstatus'].forEach(string);
  flag('ispendactblocked');
  flag('isRemarksBlocked');
  if (hasItcInputs(section)) {
    flag('itcRedReqBlocked');
  }
  flag('isEdit');
  return json;
}

export interface ImsUpload {
  rtin: string;
  reqtyp: 'SAVE';
  invdata: Partial<Record<ImsSection, Json[]>>;
}

/** Throws if nothing changed, or if a changed record is not allowed. */
export function buildIms(
  gstin: string,
  records: ImsRecord[],
  choices: ReadonlyMap<string, ImsChoice>
): ImsUpload {
  const invdata: ImsUpload['invdata'] = {};
  for (const section of imsSections) {
    for (const record of records) {
      const choice = choices.get(record.id);
      if (record.section !== section || !choice || !isChanged(record, choice)) {
        continue;
      }
      const problem = choiceProblem(record, choice);
      if (problem) {
        throw new Error(`${record.number}: ${problem}`);
      }
      (invdata[section] ??= []).push(toJson(record, choice));
    }
  }
  if (!Object.keys(invdata).length) {
    throw new Error(
      t`Nothing has been changed, so there is nothing to upload.`
    );
  }
  return { rtin: gstin, reqtyp: 'SAVE', invdata };
}
