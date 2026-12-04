/**
 * Cheque helpers: Indian-system amount in words (lakh, crore), figures with
 * Indian digit grouping, the eight date boxes (DDMMYYYY) of a CTS-2010
 * cheque, and post-dated cheque status.
 */

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

function belowHundred(n: number): string {
  if (n < 20) {
    return ONES[n];
  }

  const unit = n % 10;
  return TENS[Math.floor(n / 10)] + (unit ? ` ${ONES[unit]}` : '');
}

function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds) {
    parts.push(`${ONES[hundreds]} Hundred`);
  }
  if (rest) {
    parts.push(belowHundred(rest));
  }
  return parts.join(' ');
}

/** Whole number in words, Indian system: 1,23,45,678 = One Crore ... */
export function integerToIndianWords(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) {
    return 'Zero';
  }

  const parts: string[] = [];
  const crore = Math.floor(n / 1_00_00_000);
  n %= 1_00_00_000;
  if (crore) {
    parts.push(`${integerToIndianWords(crore)} Crore`);
  }

  const lakh = Math.floor(n / 1_00_000);
  n %= 1_00_000;
  if (lakh) {
    parts.push(`${belowHundred(lakh)} Lakh`);
  }

  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (thousand) {
    parts.push(`${belowHundred(thousand)} Thousand`);
  }

  if (n) {
    parts.push(belowThousand(n));
  }

  return parts.join(' ');
}

/** "Rupees One Lakh Twenty Thousand and Fifty Paise Only" */
export function getChequeAmountInWords(amount: number): string {
  const rounded = Math.round(Math.abs(amount) * 100);
  const rupees = Math.floor(rounded / 100);
  const paise = rounded % 100;
  let words = `Rupees ${integerToIndianWords(rupees)}`;
  if (paise) {
    words += ` and ${belowHundred(paise)} Paise`;
  }
  return `${words} Only`;
}

/** 120500.5 -> "1,20,500.50" */
export function formatIndianFigures(amount: number): string {
  const [whole, fraction] = Math.abs(amount).toFixed(2).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest
    ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`
    : last3;
  return `${grouped}.${fraction}`;
}

/** The eight digits for the DDMMYYYY boxes. */
export function getChequeDateDigits(date: Date | string): string[] {
  const d = typeof date === 'string' ? new Date(date) : date;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}${mm}${d.getFullYear()}`.split('');
}

function dayNumber(value: Date | string): number {
  const d = typeof value === 'string' ? new Date(value) : value;
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
}

/** Days from today to the cheque date: negative once the date has passed. */
export function getDaysToChequeDate(
  chequeDate: Date | string,
  today: Date | string = new Date()
): number {
  return Math.round(dayNumber(chequeDate) - dayNumber(today));
}

export function isChequeDateInFuture(
  chequeDate: Date | string,
  today: Date | string = new Date()
): boolean {
  return getDaysToChequeDate(chequeDate, today) > 0;
}
