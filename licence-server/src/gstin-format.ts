// GENERATED COPY of assist/common/gstin.ts.
// Do not edit here: edit assist/common/gstin.ts, then run `npm run sync`.
// A test fails if the two differ. The copy exists because the Vercel
// Function can only load files inside this ES-module package.

/**
 * GSTIN helpers: checksum validation and OCR repair.
 *
 * A GSTIN is 15 characters: 2-digit state code, 10-character PAN,
 * entity number, the letter Z, and a base-36 check character.
 */

const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARSET.indexOf(first14[i]);
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET[(36 - (sum % 36)) % 36];
}

export function isValidGstin(value: string): boolean {
  const gstin = value.toUpperCase();
  return SHAPE.test(gstin) && gstinCheckChar(gstin.slice(0, 14)) === gstin[14];
}

export function gstinStateCode(gstin: string): string {
  return gstin.slice(0, 2);
}

// Characters OCR commonly confuses, keyed by what the slot must hold.
const toDigit: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  B: '8',
  G: '6',
  T: '7',
};
const toLetter: Record<string, string> = {
  '0': 'O',
  '1': 'I',
  '2': 'Z',
  '5': 'S',
  '8': 'B',
  '6': 'G',
  '7': 'T',
  '4': 'A',
};

// d = digit, a = letter, x = either, z = the letter Z
const SLOTS = 'ddaaaaaddddaxzx';

/**
 * Repairs common OCR confusions slot by slot and returns the GSTIN only
 * if the checksum then passes, so a repair can never invent a GSTIN.
 */
export function repairGstin(candidate: string): string | null {
  const raw = candidate.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (raw.length === 16) {
    return repairStutter(raw);
  }
  if (raw.length !== 15) {
    return null;
  }
  if (isValidGstin(raw)) {
    return raw;
  }
  let fixed = '';
  for (let i = 0; i < 15; i++) {
    const ch = raw[i];
    const slot = SLOTS[i];
    if (slot === 'd') {
      fixed += toDigit[ch] ?? ch;
    } else if (slot === 'a') {
      fixed += toLetter[ch] ?? ch;
    } else if (slot === 'z') {
      fixed += ch === '2' ? 'Z' : ch;
    } else {
      fixed += ch;
    }
  }
  return isValidGstin(fixed) ? fixed : null;
}

/**
 * OCR sometimes reads the "Z" near the end twice ("1ZZ1", "Z2Z"). Drops one
 * of two neighbouring Z/2 characters, and accepts the result only when
 * exactly one such drop gives a GSTIN that passes the checksum.
 */
function repairStutter(raw: string): string | null {
  const results = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const isZ = (c?: string) => c === 'Z' || c === '2';
    if (!isZ(raw[i]) || !(isZ(raw[i - 1]) || isZ(raw[i + 1]))) {
      continue;
    }
    const fixed = repairGstin(raw.slice(0, i) + raw.slice(i + 1));
    if (fixed) {
      results.add(fixed);
    }
  }
  return results.size === 1 ? [...results][0] : null;
}

/** Finds every valid GSTIN in free text, repairing OCR errors where safe. */
export function findGstins(text: string): string[] {
  const found: string[] = [];
  const tokens = text.toUpperCase().match(/[0-9A-Z]+/g) ?? [];
  const add = (candidate: string) => {
    const gstin = repairGstin(candidate);
    if (gstin && !found.includes(gstin)) {
      found.push(gstin);
    }
    return !!gstin;
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if ((token.length === 15 || token.length === 16) && add(token)) {
      continue;
    }
    // A label glued on, e.g. "GSTIN27AAPFU0939F1ZV"
    if (token.length > 15 && add(token.slice(-15))) {
      continue;
    }
    // OCR sometimes splits the GSTIN into two or three pieces.
    let joined = token;
    for (let j = i + 1; j < tokens.length && joined.length < 16; j++) {
      joined += tokens[j];
      if ((joined.length === 15 || joined.length === 16) && add(joined)) {
        i = j;
        break;
      }
    }
  }
  return found;
}
