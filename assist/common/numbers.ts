/** Parses an amount as printed on Indian bills: "1,23,456.78", "Rs. 450/-". */
export function parseAmount(text: string): number | null {
  const cleaned = text
    .replace(/(rs\.?|inr|₹)/gi, '')
    .replace(/\/-$/, '')
    .replace(/[,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    return null;
  }
  return Number(cleaned);
}

/** All amounts on a line, in order. Ignores percentages like "18%". */
export function amountsInLine(line: string): number[] {
  const amounts: number[] = [];
  const pattern =
    /(?<![\w.])\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?(?![\d%]|\s*%)|(?<![\w.,])\d+(?:\.\d{1,2})?(?![\d%,]|\s*%)/g;
  for (const match of line.matchAll(pattern)) {
    const value = parseAmount(match[0]);
    if (value !== null) {
      amounts.push(value);
    }
  }
  return amounts;
}

const units: Record<string, number> = {
  zero: 0,
  one: 1,
  a: 1,
  an: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  dozen: 12,
  // Hinglish, as spoken in Latin script. "do" (two) is left out
  // because it clashes with the English word.
  ek: 1,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  bees: 20,
  pachas: 50,
  pachaas: 50,
};

const scales: Record<string, number> = {
  hundred: 100,
  sau: 100,
  thousand: 1000,
  hazar: 1000,
  hazaar: 1000,
  k: 1000,
  lakh: 100000,
  lac: 100000,
  lakhs: 100000,
  crore: 10000000,
  crores: 10000000,
};

/**
 * Rewrites spoken numbers as digits: "ten bags" -> "10 bags",
 * "two lakh fifty thousand" -> "250000", "5k" -> "5000".
 */
export function normalizeSpokenNumbers(text: string): string {
  const words = text
    .replace(/(\d)\s*k\b/gi, '$1 k')
    .replace(/(\d),(?=\d)/g, '$1')
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  let total = 0;
  let current = 0;
  let active = false;
  let afterScale = false;

  const flush = () => {
    if (active) {
      out.push(String(total + current));
    }
    total = 0;
    current = 0;
    active = false;
    afterScale = false;
  };

  for (let i = 0; i < words.length; i++) {
    const raw = words[i];
    const word = raw.toLowerCase().replace(/[^a-z0-9.]/g, '');
    const trailing = raw.match(/[,;:!?]+$/)?.[0] ?? '';
    const isNumeric = /^\d+(\.\d+)?$/.test(word);
    const isArticle = word === 'a' || word === 'an';
    // "a" and "an" count only before a scale or a number word ("a hundred").
    const next = words[i + 1]?.toLowerCase().replace(/[^a-z]/g, '');
    if (isArticle && !(next && (next in scales || next === 'dozen'))) {
      flush();
      out.push(raw);
      continue;
    }
    if (word === 'k' && !active) {
      out.push(raw);
      continue;
    }
    if (isNumeric || word in units) {
      const value = isNumeric ? Number(word) : units[word];
      const combines =
        !isNumeric &&
        active &&
        ((current >= 20 && current < 100 && current % 10 === 0 && value < 10) ||
          (afterScale && value < 100));
      if (active && !combines && (current !== 0 || !afterScale)) {
        flush();
      }
      current += value;
      active = true;
      afterScale = false;
    } else if (word in scales && active) {
      const scale = scales[word];
      if (scale === 100) {
        current = (current || 1) * scale;
      } else {
        total += (current || 1) * scale;
        current = 0;
      }
      afterScale = true;
    } else if (
      word === 'and' &&
      afterScale &&
      next &&
      (next in units || /^\d/.test(next))
    ) {
      continue;
    } else {
      flush();
      out.push(raw);
      continue;
    }
    if (trailing) {
      flush();
      out[out.length - 1] += trailing;
    }
  }
  flush();
  return out.join(' ');
}
