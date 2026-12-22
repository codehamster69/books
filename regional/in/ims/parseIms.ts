/**
 * Reads the IMS JSON downloaded from the GST portal (Services → Returns →
 * Invoice Management System), following the import code of GSTN's IMS Offline
 * Tool v2.0: `rtin` and `imsDetails.{b2b, b2ba, b2bdn, b2bdna, b2bcn, b2bcna,
 * ecom, ecoma}`. Amounts become exact decimal strings and each raw record is
 * kept, because the upload file repeats most of it unchanged.
 */
import { t } from 'fyo';
import {
  DEFAULT_MONEY_SCALE,
  unitsFromDecimal,
  unitsToDecimal,
} from 'utils/exactMoney';

export const imsSections = [
  'b2b',
  'b2ba',
  'b2bdn',
  'b2bdna',
  'b2bcn',
  'b2bcna',
  'ecom',
  'ecoma',
] as const;
export type ImsSection = typeof imsSections[number];

/** N: no action, A: accepted, R: rejected, P: pending */
export type ImsAction = 'N' | 'A' | 'R' | 'P';
export type ImsDocType = 'Invoice' | 'Debit Note' | 'Credit Note';

export const taxHeads = ['igst', 'cgst', 'sgst', 'cess'] as const;
export type TaxHead = typeof taxHeads[number];
export type HeadAmounts = Record<TaxHead, string>;

/** Sections for which the tool takes the ITC reduction inputs. */
const itcSections: ImsSection[] = [
  'b2ba',
  'b2bdna',
  'b2bcn',
  'b2bcna',
  'ecoma',
];
export const hasItcInputs = (section: ImsSection) =>
  itcSections.includes(section);

export type Json = Record<string, unknown>;

export interface ImsRecord extends HeadAmounts {
  /** Position in the file, unique within it */
  id: string;
  section: ImsSection;
  docType: ImsDocType;
  amendment: boolean;
  /** Supplier (or e-commerce operator) GSTIN */
  gstin: string;
  tradeName: string;
  number: string;
  /** `YYYY-MM-DD`, empty when the file's date cannot be read */
  date: string;
  originalNumber: string;
  originalDate: string;
  value: string;
  taxable: string;
  /** Action already on the portal */
  action: ImsAction;
  remarks: string;
  source: string;
  /** Supplier's return period, `MMYYYY` */
  period: string;
  filingStatus: string;
  pendingBlocked: boolean;
  remarksBlocked: boolean;
  /** True unless the file says ITC reduction inputs are not blocked */
  itcBlocked: boolean;
  raw: Json;
}

export interface ImsFile {
  gstin: string;
  records: ImsRecord[];
  /** Sections this version of Ledra does not handle, with record counts */
  unknownSections: { name: string; count: number }[];
}

function isObject(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function text(value: unknown) {
  return value === undefined || value === null ? '' : String(value).trim();
}

const scale = DEFAULT_MONEY_SCALE;

/** An amount from the file; the tool keeps two decimals and drops the rest. */
export function amount(value: unknown) {
  if (text(value) === '') {
    return '0';
  }
  const match = /^(-?\d+)(\.\d{1,2})?\d*$/.exec(text(value));
  if (!match) {
    throw new Error(t`IMS file: "${text(value)}" is not an amount.`);
  }
  return unitsToDecimal(
    unitsFromDecimal(match[1] + (match[2] ?? ''), scale),
    scale
  );
}

function isoDate(value: unknown) {
  const match = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text(value));
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '';
}

const flag = (value: unknown) => text(value).toUpperCase();

function parseRecord(section: ImsSection, raw: Json, index: number): ImsRecord {
  const isNote = /dn|cn/.test(section);
  const amendment = section.endsWith('a');
  const action = flag(raw.action);
  let docType: ImsDocType = 'Invoice';
  if (isNote) {
    docType = section.includes('dn') ? 'Debit Note' : 'Credit Note';
  }
  return {
    id: `${section}-${index}`,
    section,
    docType,
    amendment,
    gstin: flag(raw.stin),
    tradeName: text(raw.tradenm),
    number: text(isNote ? raw.nt_num : raw.inum),
    date: isoDate(isNote ? raw.nt_dt : raw.idt),
    originalNumber: amendment ? text(isNote ? raw.ont_num : raw.oinum) : '',
    originalDate: amendment ? isoDate(isNote ? raw.ont_dt : raw.oidt) : '',
    value: amount(raw.val),
    taxable: amount(raw.txval),
    igst: amount(raw.iamt),
    cgst: amount(raw.camt),
    sgst: amount(raw.samt),
    cess: amount(raw.cess),
    action: action === 'A' || action === 'R' || action === 'P' ? action : 'N',
    remarks: text(raw.remarks),
    source: text(raw.srcform),
    period: text(raw.rtnprd),
    filingStatus: text(raw.srcfilstatus),
    pendingBlocked: flag(raw.ispendactblocked) === 'Y',
    remarksBlocked: flag(raw.isRemarksBlocked) === 'Y',
    itcBlocked: flag(raw.itcRedReqBlocked) !== 'N',
    raw,
  };
}

export function parseIms(json: unknown): ImsFile {
  const root = isObject(json) ? json : {};
  const details = root.imsDetails;
  const gstin = flag(root.rtin);
  if (!isObject(details) || !gstin) {
    throw new Error(
      t`This is not an IMS file. On the GST portal open the Invoice Management System and download the JSON for the offline tool.`
    );
  }
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]{2}[0-9A-Z]$/.test(gstin)) {
    throw new Error(t`The GSTIN ${gstin} in this file is not valid.`);
  }

  const records: ImsRecord[] = [];
  const unknownSections: ImsFile['unknownSections'] = [];
  for (const [name, value] of Object.entries(details)) {
    const section = imsSections.find((s) => s === name);
    if (!section) {
      const count = Array.isArray(value) ? value.length : 1;
      if (count) {
        unknownSections.push({ name, count });
      }
      continue;
    }
    if (!Array.isArray(value) || !value.every(isObject)) {
      throw new Error(t`The ${name} section of this IMS file is damaged.`);
    }
    value.forEach((raw, i) => records.push(parseRecord(section, raw, i)));
  }

  return { gstin, records, unknownSections };
}
