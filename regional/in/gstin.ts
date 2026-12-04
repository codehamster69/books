/**
 * GSTIN checks that need no internet (shape, state code and the check
 * character), and the optional online lookup of the registered name and
 * address. The lookup itself runs in the desktop app's main process; it is
 * plugged in with setGstinLookup so that models and tests stay offline.
 */
import { isValidGstin, repairGstin } from '../../assist/common/gstin';
import { getStateName } from 'regional/in/gst-rules';
import { getPanFromGstin } from 'regional/in/tds-rules';

export function normalizeGstin(value: unknown): string {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
}

export type GstinCheck =
  | {
      ok: true;
      gstin: string;
      stateCode: string;
      stateName: string;
      pan: string;
    }
  | {
      ok: false;
      gstin: string;
      reason: string;
      /** "checksum": right shape, but the last character doesn't match. */
      kind: 'format' | 'checksum';
      suggestion?: string;
    };

const SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

export function checkGstin(value: unknown): GstinCheck {
  const gstin = normalizeGstin(value);
  const fail = (
    reason: string,
    kind: 'format' | 'checksum' = 'format'
  ): GstinCheck => {
    const repaired = repairGstin(gstin);
    const suggestion =
      repaired && repaired !== gstin && getStateName(repaired.slice(0, 2))
        ? repaired
        : undefined;
    return { ok: false, gstin, reason, kind, suggestion };
  };

  if (gstin.length !== 15) {
    return fail(`a GSTIN has 15 characters, this has ${gstin.length}`);
  }
  if (!SHAPE.test(gstin)) {
    return fail(
      'a GSTIN is a 2-digit state code, a 10-character PAN, one character, the letter Z and a check character'
    );
  }
  const stateCode = gstin.slice(0, 2);
  const stateName = getStateName(stateCode);
  if (!stateName) {
    return fail(`${stateCode} is not a GST state code`);
  }
  if (!isValidGstin(gstin)) {
    return fail(
      'its last character does not match the rest, so it is probably mistyped',
      'checksum'
    );
  }
  return { ok: true, gstin, stateCode, stateName, pan: getPanFromGstin(gstin) };
}

/** What the lookup service returns for a GSTIN, in Ledra's own words. */
export interface GstinDetails {
  gstin: string;
  legalName: string;
  tradeName: string;
  /** As the GST portal says it: "Active", "Cancelled", "Suspended", ... */
  status: string;
  taxpayerType: string;
  constitution: string;
  /** YYYY-MM-DD */
  registeredOn: string;
  address: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    pincode: string;
  };
  /** ISO time the details were read from the GST system. */
  checkedAt: string;
}

export type GstinLookupResult =
  | { found: true; details: GstinDetails }
  | { found: false; message: string }
  | { error: string };

export type GstinLookup = (gstin: string) => Promise<GstinLookupResult>;

let lookup: GstinLookup | undefined;

export function setGstinLookup(fn: GstinLookup | undefined) {
  lookup = fn;
}

export function canLookupGstin(): boolean {
  return !!lookup;
}

export async function lookupGstin(gstin: string): Promise<GstinLookupResult> {
  if (!lookup) {
    return { error: 'GSTIN lookup is not available here.' };
  }
  try {
    return await lookup(normalizeGstin(gstin));
  } catch (error) {
    return { error: (error as Error).message || 'GSTIN lookup failed.' };
  }
}

export { isValidGstin };
