/**
 * Small, dependency-free fuzzy matching for names spoken aloud or read by
 * OCR. Speech-to-text spells Indian names in many ways ("Sharma Traders",
 * "Sharmaa Trader"), so matching works on normalized tokens and scores with
 * Jaro-Winkler rather than requiring exact text.
 */

// Words that add little to identifying a party or item.
const STOP_WORDS = new Set([
  'the',
  'm/s',
  'ms',
  'messrs',
  'pvt',
  'private',
  'ltd',
  'limited',
  'llp',
  'co',
  'company',
  'and',
  '&',
  'of',
  'shri',
  'sri',
  'mr',
  'mrs',
]);

export function normalizeName(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9&/ ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w))
    .map(simplifySpelling);
}

/** Folds spelling variants that speech engines produce for Indian words. */
function simplifySpelling(word: string): string {
  return word
    .replace(/(.)\1+/g, '$1') // aa -> a, ll -> l
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/s$/, (m) => (word.length > 4 ? '' : m)); // plurals
}

export function jaroWinkler(a: string, b: string): number {
  if (a === b) {
    return 1;
  }
  if (!a.length || !b.length) {
    return 0;
  }
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatch = new Array<boolean>(a.length).fill(false);
  const bMatch = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(i + range + 1, b.length);
    for (let j = lo; j < hi; j++) {
      if (!bMatch[j] && a[i] === b[j]) {
        aMatch[i] = bMatch[j] = true;
        matches++;
        break;
      }
    }
  }
  if (!matches) {
    return 0;
  }
  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatch[i]) {
      continue;
    }
    while (!bMatch[k]) {
      k++;
    }
    if (a[i] !== b[k]) {
      transpositions++;
    }
    k++;
  }
  const m = matches;
  const jaro = (m / a.length + m / b.length + (m - transpositions / 2) / m) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) {
    prefix++;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Scores how well spoken words match a stored name, from 0 to 1.
 * Every word of the stored name should be heard; extra spoken words cost less.
 */
export function nameSimilarity(spoken: string, stored: string): number {
  const said = normalizeName(spoken);
  const name = normalizeName(stored);
  if (!said.length || !name.length) {
    return 0;
  }
  const joinedScore = jaroWinkler(said.join(''), name.join(''));
  let total = 0;
  for (const word of name) {
    let best = 0;
    for (const heard of said) {
      best = Math.max(best, jaroWinkler(word, heard));
    }
    total += best;
  }
  const coverage = total / name.length;
  const extra = Math.max(0, said.length - name.length) * 0.04;
  return Math.max(joinedScore, coverage) - extra;
}

export interface Match<T> {
  value: T;
  score: number;
  /** Start and end word index of the spoken span that matched. */
  span: [number, number];
}

/**
 * Finds the stored name that best matches any run of words in the text.
 * Returns null when nothing clears the threshold.
 */
export function findBestMatch<T>(
  words: string[],
  candidates: readonly T[],
  getName: (value: T) => string,
  threshold = 0.86
): Match<T> | null {
  let best: Match<T> | null = null;
  for (const candidate of candidates) {
    const name = getName(candidate);
    const length = Math.max(1, normalizeName(name).length);
    for (let size = Math.max(1, length - 1); size <= length + 1; size++) {
      for (let start = 0; start + size <= words.length; start++) {
        const span = words.slice(start, start + size).join(' ');
        const score = nameSimilarity(span, name);
        if (
          score >= threshold &&
          (!best ||
            score > best.score + 1e-9 ||
            (Math.abs(score - best.score) < 1e-9 &&
              size > best.span[1] - best.span[0]))
        ) {
          best = { value: candidate, score, span: [start, start + size] };
        }
      }
    }
  }
  return best;
}
