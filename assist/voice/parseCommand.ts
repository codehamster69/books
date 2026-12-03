/**
 * Turns a spoken instruction into a draft voucher, with no AI service.
 *
 * "sales invoice to Sharma Traders, 10 bags cement at 350, 18% GST"
 *   -> { type: SalesInvoice, party: Sharma Traders,
 *        lines: [{ item: Cement, qty: 10, rate: 350 }], taxRate: 18 }
 *
 * Names are matched against the company's own parties and items, so the
 * speech engine does not need to spell them exactly. Anything the parser
 * is unsure of comes back as a warning, and the user always confirms.
 */
import { findBestMatch, nameSimilarity, normalizeName } from '../common/fuzzy';

const PARTY_PHRASE =
  /\b(?:to|from|party|customer|supplier|ko|se)\s+((?:[a-z]+\s?){1,4}?)(?=\s*(?:,|\d|$|\bfor\b|\bat\b))/;
import { normalizeSpokenNumbers } from '../common/numbers';

export type VoiceVoucherType =
  | 'SalesInvoice'
  | 'PurchaseInvoice'
  | 'PaymentReceive'
  | 'PaymentPay';

export interface VoiceParty {
  name: string;
  role?: string;
}

export interface VoiceItem {
  name: string;
  unit?: string;
  rate?: number;
}

export interface VoiceContext {
  parties: readonly VoiceParty[];
  items: readonly VoiceItem[];
  /** ISO date used for "today" */
  today: string;
}

export interface VoiceLine {
  heard: string;
  item: string | null;
  score: number;
  qty: number;
  rate: number | null;
  unit: string;
}

export interface VoiceDraft {
  transcript: string;
  type: VoiceVoucherType | null;
  party: { heard: string; name: string | null; score: number };
  date: string;
  lines: VoiceLine[];
  /** GST rate in percent, when spoken */
  taxRate: number | null;
  /** true when the user said IGST */
  interState: boolean | null;
  /** Rates were spoken including tax */
  ratesIncludeTax: boolean;
  /** Payment amount, for receipts and payments */
  amount: number | null;
  paymentMode: 'Cash' | 'Bank' | null;
  warnings: string[];
}

const UNITS = new Map<string, string>([
  ['bag', 'Bag'],
  ['bags', 'Bag'],
  ['bori', 'Bag'],
  ['kg', 'Kg'],
  ['kgs', 'Kg'],
  ['kilo', 'Kg'],
  ['kilos', 'Kg'],
  ['kilogram', 'Kg'],
  ['kilograms', 'Kg'],
  ['gram', 'Gram'],
  ['grams', 'Gram'],
  ['piece', 'Unit'],
  ['pieces', 'Unit'],
  ['pcs', 'Unit'],
  ['pc', 'Unit'],
  ['nos', 'Unit'],
  ['units', 'Unit'],
  ['unit', 'Unit'],
  ['box', 'Box'],
  ['boxes', 'Box'],
  ['packet', 'Packet'],
  ['packets', 'Packet'],
  ['carton', 'Carton'],
  ['cartons', 'Carton'],
  ['bottle', 'Bottle'],
  ['bottles', 'Bottle'],
  ['litre', 'Litre'],
  ['litres', 'Litre'],
  ['liter', 'Litre'],
  ['liters', 'Litre'],
  ['ltr', 'Litre'],
  ['meter', 'Meter'],
  ['meters', 'Meter'],
  ['metre', 'Meter'],
  ['metres', 'Meter'],
  ['mtr', 'Meter'],
  ['ton', 'Tonne'],
  ['tons', 'Tonne'],
  ['tonne', 'Tonne'],
  ['tonnes', 'Tonne'],
  ['quintal', 'Quintal'],
  ['quintals', 'Quintal'],
  ['dozen', 'Dozen'],
]);

// Words that carry structure, not names.
const FILLER = new Set([
  'a',
  'an',
  'the',
  'of',
  'at',
  'rate',
  'rs',
  'each',
  'per',
  'for',
  'with',
  'to',
  'from',
  'by',
  'in',
  'on',
  'and',
  'aur',
  'plus',
  'also',
  'make',
  'create',
  'new',
  'please',
  'invoice',
  'bill',
  'sales',
  'sale',
  'sell',
  'sold',
  'purchase',
  'purchased',
  'bought',
  'buy',
  'party',
  'customer',
  'supplier',
  'item',
  'items',
  'ka',
  'ki',
  'ke',
  'ko',
  'se',
  'ne',
  'banao',
  'bana',
  'do',
  'karo',
  'wala',
  'wali',
  'worth',
  'total',
  'price',
  'rupees',
  'rupaye',
  'rupay',
  'only',
  'gst',
  'tax',
  'payment',
  'received',
  'receipt',
  'paid',
  'pay',
  'cash',
  'bank',
  'upi',
  'cheque',
  'neft',
  'rtgs',
  'imps',
  'voucher',
  'entry',
  'dated',
  'date',
  'today',
  'yesterday',
  'is',
  'was',
  'me',
  'mein',
  'hai',
  'tha',
  'liya',
  'diya',
  'kiya',
  'kharida',
  'becha',
  'bikri',
  'kharid',
  'mila',
]);

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isoDate(year: number, month: number, day: number): string {
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(
    2,
    '0'
  )}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso)
    ? iso
    : '';
}

function normalize(transcript: string): string {
  let text = ` ${transcript.toLowerCase()} `
    .replace(/₹\s*/g, ' rs ')
    .replace(/\brs\.?(?=\s|\d)/g, ' rs ')
    .replace(/\binr\b/g, ' rs ')
    .replace(/@/g, ' at ')
    .replace(/\bper\s*cent\b/g, ' percent ')
    .replace(/(\d)\s*%/g, '$1 percent ')
    .replace(/%/g, ' percent ')
    .replace(/(\d)(?=[a-z])/g, '$1 ')
    .replace(/[“”"!?;]/g, ' ');
  text = normalizeSpokenNumbers(text);
  // Keep commas and full stops as soft separators between line items.
  return text
    .replace(/(\D)[,.](?=\s|$)/g, '$1 , ')
    .replace(/(\d)[,](?=\s)/g, '$1 , ')
    .replace(/(\d)\.(?=\s|$)/g, '$1 , ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectType(text: string): VoiceVoucherType | null {
  const has = (re: RegExp) => re.test(text);
  const sale = has(
    /\b(sales?|sell|sold|selling|bikri|becha|bechi|beche|bill to|invoice to)\b/
  );
  const purchase = has(
    /\b(purchases?|purchased|bought|buy|kharid\w*|bill from|invoice from)\b/
  );
  const receive = has(
    /\b(receipt|received|receive|got|mila|mile|jama|payment from)\b/
  );
  const pay = has(/\b(paid|pay|payment to|diya|diye|bhugtan)\b/);
  const invoiceWord = has(/\b(invoice|bill)\b/);

  if (sale && !purchase) {
    return 'SalesInvoice';
  }
  if (purchase && !sale) {
    return 'PurchaseInvoice';
  }
  if (receive && !pay && !invoiceWord) {
    return 'PaymentReceive';
  }
  if (pay && !receive && !invoiceWord) {
    return 'PaymentPay';
  }
  return null;
}

function takeTax(text: string, draft: VoiceDraft): string {
  if (/\bigst\b|\binter\s*state\b|\bdusre state\b/.test(text)) {
    draft.interState = true;
  } else if (/\b(cgst|sgst|intra\s*state|local)\b/.test(text)) {
    draft.interState = false;
  }
  if (
    /\b(including|inclusive|incl|inc)\b(\s+of)?\s+(gst|tax)\b|\bgst\s+(included|inclusive)\b/.test(
      text
    )
  ) {
    draft.ratesIncludeTax = true;
  }
  if (
    /\b(without|no|zero|nil)\s+(gst|tax)\b|\b(tax\s*free|exempt(ed)?)\b/.test(
      text
    )
  ) {
    draft.taxRate = 0;
  }
  const match =
    /(\d+(?:\.\d+)?)\s+percent(?:\s+(?:igst|gst|tax|cgst|sgst))?/.exec(text);
  if (match) {
    draft.taxRate = Number(match[1]);
  } else {
    const bare =
      /\b(?:gst|igst|tax)\s+(?:at\s+|of\s+)?(\d+(?:\.\d+)?)\b(?!\s*(?:rs|rupees))/.exec(
        text
      );
    if (bare && Number(bare[1]) <= 40) {
      draft.taxRate = Number(bare[1]);
      return text.replace(bare[0], ' , ');
    }
  }
  return text
    .replace(
      /(\d+(?:\.\d+)?)\s+percent(?:\s+(?:igst|gst|tax|cgst|sgst))?/g,
      ' , '
    )
    .replace(
      /\b(including|inclusive|incl|inc)\b(\s+of)?\s+(gst|tax)\b|\bgst\s+(included|inclusive)\b/g,
      ' '
    )
    .replace(
      /\b(without|no|zero|nil)\s+(gst|tax)\b|\b(tax\s*free|exempt(ed)?)\b/g,
      ' '
    )
    .replace(/\b(igst|cgst|sgst|inter\s*state|intra\s*state)\b/g, ' ');
}

function takeDate(text: string, draft: VoiceDraft, today: string): string {
  const year = Number(today.slice(0, 4));
  const rules: [RegExp, (m: RegExpExecArray) => string][] = [
    [/\bday before yesterday\b|\bparson\b/, () => addDays(today, -2)],
    [/\byesterday\b/, () => addDays(today, -1)],
    [/\btoday\b|\baaj\b/, () => today],
    [
      /\b(\d{1,2})\s+(\d{1,2})\s+(\d{4}|\d{2})\b(?=\s*(?:,|$))/,
      (m) =>
        isoDate(
          Number(m[3].length === 2 ? `20${m[3]}` : m[3]),
          Number(m[2]),
          Number(m[1])
        ),
    ],
    [
      /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/,
      (m) =>
        isoDate(
          Number(m[3].length === 2 ? `20${m[3]}` : m[3]),
          Number(m[2]),
          Number(m[1])
        ),
    ],
    [
      /\b(?:on\s+)?(\d{1,2})\s*(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+(\d{4}))?\b/,
      (m) => isoDate(m[3] ? Number(m[3]) : year, MONTHS[m[2]], Number(m[1])),
    ],
    [
      /\b(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?\b/,
      (m) => isoDate(m[3] ? Number(m[3]) : year, MONTHS[m[1]], Number(m[2])),
    ],
  ];
  for (const [pattern, toDate] of rules) {
    const match = pattern.exec(text);
    if (match) {
      const date = toDate(match);
      if (date) {
        draft.date = date;
        return text.replace(match[0], ' , ');
      }
    }
  }
  return text;
}

function takePaymentMode(text: string, draft: VoiceDraft) {
  if (/\b(cash|nakad|nagad)\b/.test(text)) {
    draft.paymentMode = 'Cash';
  } else if (
    /\b(bank|upi|cheque|check|neft|rtgs|imps|online|gpay|phonepe|paytm)\b/.test(
      text
    )
  ) {
    draft.paymentMode = 'Bank';
  }
}

function isNumber(word: string) {
  return /^\d+(\.\d+)?$/.test(word);
}

const RATE_WORDS = new Set([
  'at',
  'rate',
  'each',
  'per',
  'rs',
  'price',
  'ka',
  'ke',
  'ki',
  'bhav',
]);
const AMOUNT_WORDS = new Set(['for', 'worth', 'total', 'amount', 'of']);

function parseLine(
  words: string[],
  items: readonly VoiceItem[]
): VoiceLine | null {
  const numbers = words
    .map((w, i) => ({ w, i }))
    .filter(({ w }) => isNumber(w));
  if (!numbers.length) {
    return null;
  }

  let qty: number | null = null;
  let rate: number | null = null;
  let amount: number | null = null;
  let unit = '';

  for (const { w, i } of numbers) {
    const value = Number(w);
    const before = words[i - 1] ?? '';
    const before2 = words[i - 2] ?? '';
    const after = words[i + 1] ?? '';
    if (UNITS.has(after) && qty === null) {
      qty = value;
      unit = UNITS.get(after)!;
    } else if (
      RATE_WORDS.has(before) ||
      (before === 'rs' && RATE_WORDS.has(before2)) ||
      after === 'each' ||
      (after === 'per' && UNITS.has(words[i + 2] ?? ''))
    ) {
      rate = value;
    } else if (AMOUNT_WORDS.has(before) && qty !== null) {
      amount = value;
    } else if (qty === null) {
      qty = value;
    } else if (rate === null) {
      rate = value;
    }
  }

  if (rate === null && amount !== null && qty) {
    rate = Math.round((amount / qty) * 100) / 100;
  }

  const nameWords = words.filter(
    (w) => !isNumber(w) && !UNITS.has(w) && !FILLER.has(w) && w !== ','
  );
  const heard = nameWords.join(' ');
  const match = findBestMatch(nameWords, items, (item) => item.name, 0.82);
  if (!match && !heard) {
    return null;
  }
  const item = match?.value;
  return {
    heard,
    item: item?.name ?? null,
    score: match ? Math.round(match.score * 100) / 100 : 0,
    qty: qty ?? 1,
    rate: rate ?? item?.rate ?? null,
    unit: unit || item?.unit || '',
  };
}

function splitLines(words: string[]): string[][] {
  const segments: string[][] = [[]];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const current = segments[segments.length - 1];
    const separator =
      word === ',' || word === 'and' || word === 'aur' || word === 'plus';
    // "and" splits only when a new quantity follows or the current line
    // already has its rate, so "salt and pepper mix" stays one item name.
    const next = words[i + 1] ?? '';
    const hasRate = current.some(
      (w, j) => isNumber(w) && RATE_WORDS.has(current[j - 1] ?? '')
    );
    if (word === ',' || (separator && (isNumber(next) || hasRate))) {
      if (current.length) {
        segments.push([]);
      }
      continue;
    }
    current.push(word);
  }
  // A segment holding only a rate ("at 350") belongs to the one before.
  const merged: string[][] = [];
  for (const segment of segments) {
    const onlyRate =
      segment.length &&
      segment.every((w) => isNumber(w) || RATE_WORDS.has(w) || FILLER.has(w)) &&
      segment.some((w) => RATE_WORDS.has(w));
    if (onlyRate && merged.length) {
      merged[merged.length - 1].push(...segment);
    } else if (segment.length) {
      merged.push(segment);
    }
  }
  return merged;
}

export function parseVoiceCommand(
  transcript: string,
  context: VoiceContext
): VoiceDraft {
  const draft: VoiceDraft = {
    transcript,
    type: null,
    party: { heard: '', name: null, score: 0 },
    date: context.today,
    lines: [],
    taxRate: null,
    interState: null,
    ratesIncludeTax: false,
    amount: null,
    paymentMode: null,
    warnings: [],
  };

  let text = normalize(transcript);
  draft.type = detectType(text);
  takePaymentMode(text, draft);
  text = takeTax(text, draft);
  text = takeDate(text, draft, context.today);

  const words = text.split(' ').filter(Boolean);

  // Party: the best match anywhere in the sentence.
  let partyMatch = findBestMatch(
    words.filter((w) => w !== ','),
    context.parties,
    (p) => p.name,
    0.87
  );

  // A short stored name can match one word of a longer spoken name
  // ("Sharma Traders" -> "Sara"). When the words after to/from name a
  // party, the whole phrase must match too, or it is a new party.
  const named = PARTY_PHRASE.exec(text)?.[1]
    .split(' ')
    .filter((w) => w && !FILLER.has(w))
    .join(' ');
  if (
    partyMatch &&
    named &&
    named.split(' ').length > partyMatch.span[1] - partyMatch.span[0] &&
    nameSimilarity(named, partyMatch.value.name) < 0.87
  ) {
    partyMatch = null;
  }
  const clean = words.filter((w) => w !== ',');
  let remaining = words;
  if (partyMatch) {
    const [start, end] = partyMatch.span;
    const spoken = clean.slice(start, end);
    draft.party = {
      heard: spoken.join(' '),
      name: partyMatch.value.name,
      score: Math.round(partyMatch.score * 100) / 100,
    };
    // Remove the matched words from the original sequence.
    let skipped = 0;
    let index = 0;
    remaining = [];
    for (const w of words) {
      if (w === ',') {
        remaining.push(w);
        continue;
      }
      if (index >= start && index < end) {
        skipped++;
        if (skipped === end - start) {
          remaining.push(',');
        }
      } else {
        remaining.push(w);
      }
      index++;
    }
  } else {
    const heard = PARTY_PHRASE.exec(text);
    draft.party.heard = heard
      ? heard[1]
          .split(' ')
          .filter((w) => !FILLER.has(w))
          .join(' ')
          .trim()
      : '';
    draft.warnings.push(
      draft.party.heard
        ? `No party named like "${draft.party.heard}" was found. Pick one or create it.`
        : 'No party was recognised. Pick one before saving.'
    );
  }

  if (!draft.type && partyMatch) {
    const role = partyMatch.value.role;
    if (role === 'Customer') {
      draft.type = 'SalesInvoice';
    } else if (role === 'Supplier') {
      draft.type = 'PurchaseInvoice';
    }
  }

  if (draft.type === 'PaymentReceive' || draft.type === 'PaymentPay') {
    const amount = remaining.find(isNumber);
    draft.amount = amount ? Number(amount) : null;
    if (draft.amount === null) {
      draft.warnings.push('No amount was heard.');
    }
    return draft;
  }

  for (const segment of splitLines(remaining)) {
    const line = parseLine(segment, context.items);
    if (line) {
      draft.lines.push(line);
    }
  }

  if (!draft.type) {
    draft.warnings.push(
      'Say "sale" or "purchase" so the right voucher is made.'
    );
  }
  if (!draft.lines.length) {
    draft.warnings.push('No items were heard.');
  }
  for (const line of draft.lines) {
    if (!line.item) {
      draft.warnings.push(`No item named like "${line.heard}" was found.`);
    }
    if (line.rate === null) {
      draft.warnings.push(`No rate was heard for ${line.item ?? line.heard}.`);
    }
  }
  return draft;
}

/** Exposed for tests and for showing why a name matched. */
export { normalizeName };
