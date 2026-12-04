/**
 * Offline search over the GST portal's HSN/SAC master (hsn-sac.json, made
 * by scripts/hsn/convert.py). The master has codes and descriptions only:
 * the portal publishes no machine-readable rate per code, so rates are
 * suggested from the user's own items instead (see suggestTaxForHsn).
 */

export interface HsnEntry {
  code: string;
  description: string;
  kind: 'HSN' | 'SAC';
}

interface HsnData {
  source: string;
  converted: string;
  hsn: [string, string][];
  sac: [string, string][];
}

interface Indexed extends HsnEntry {
  lower: string;
}

let loading: Promise<Indexed[]> | undefined;

/**
 * Everyday words the official descriptions don't use. Each maps to words
 * that do appear in the master; extend when users report a miss.
 */
export const HSN_ALIASES: Record<string, string> = {
  laptop: 'portable automatic data processing',
  notebook: 'portable automatic data processing',
  computer: 'automatic data processing machines',
  mobile: 'telephones for cellular',
  phone: 'telephone',
  fridge: 'refrigerator',
  ac: 'air conditioning',
  tv: 'television',
  tshirt: 't-shirt',
  car: 'motor cars',
  ca: 'accounting',
  chartered: 'accounting',
};

/** Loads the 1.5 MB master only when a search first needs it. */
export function loadHsnMaster(): Promise<Indexed[]> {
  loading ??= import('./hsn-sac.json').then((module) => {
    const data = ((module as unknown as { default?: HsnData }).default ??
      module) as unknown as HsnData;
    const entries: Indexed[] = [];
    for (const [code, description] of data.hsn) {
      entries.push({
        code,
        description,
        kind: 'HSN',
        lower: description.toLowerCase(),
      });
    }
    for (const [code, description] of data.sac) {
      entries.push({
        code,
        description,
        kind: 'SAC',
        lower: description.toLowerCase(),
      });
    }
    return entries;
  });
  return loading;
}

export async function getHsnEntry(code: string): Promise<HsnEntry | undefined> {
  const wanted = String(code ?? '').trim();
  if (!wanted) {
    return undefined;
  }
  const found = (await loadHsnMaster()).find((e) => e.code === wanted);
  return found && strip(found);
}

/**
 * Digits search by code prefix (shortest codes first, so "8471" shows the
 * heading before its sub-items). Words must all appear in the description;
 * matches at the start of a word rank higher.
 */
export async function searchHsn(
  query: string,
  limit = 50
): Promise<HsnEntry[]> {
  const text = String(query ?? '')
    .trim()
    .toLowerCase();
  if (!text) {
    return [];
  }
  const entries = await loadHsnMaster();

  const digits = text.replace(/\s+/g, '');
  if (/^\d+$/.test(digits)) {
    return entries
      .filter((e) => e.code.startsWith(digits))
      .sort(
        (a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code)
      )
      .slice(0, limit)
      .map(strip);
  }

  const words = text.split(/[^a-z0-9-]+/).filter(Boolean);
  if (!words.length) {
    return [];
  }
  const aliased = words.flatMap((w) => (HSN_ALIASES[w] ?? w).split(' '));
  const direct = rank(entries, words, limit);
  if (aliased.join(' ') === words.join(' ')) {
    return direct;
  }
  // Alias matches first: "tv" should show televisions before "tvs" codes.
  const merged = rank(entries, aliased, limit);
  const seen = new Set(merged.map((e) => e.code));
  for (const entry of direct) {
    if (!seen.has(entry.code)) {
      merged.push(entry);
    }
  }
  return merged.slice(0, limit);
}

function rank(entries: Indexed[], words: string[], limit: number): HsnEntry[] {
  const scored: { entry: Indexed; score: number }[] = [];
  for (const entry of entries) {
    let score = 0;
    let ok = true;
    for (const word of words) {
      const at = entry.lower.indexOf(word);
      if (at === -1) {
        ok = false;
        break;
      }
      const wordStart = at === 0 || !/[a-z0-9]/.test(entry.lower[at - 1]);
      score += wordStart ? 0 : 2;
    }
    if (ok) {
      // Short descriptions are closer matches than long ones.
      scored.push({ entry, score: score + entry.lower.length / 200 });
    }
  }
  return scored
    .sort(
      (a, b) => a.score - b.score || a.entry.code.localeCompare(b.entry.code)
    )
    .slice(0, limit)
    .map(({ entry }) => strip(entry));
}

function strip({ code, description, kind }: Indexed): HsnEntry {
  return { code, description, kind };
}

/** Sentence case for the master's ALL CAPS descriptions. */
export function readableHsnDescription(description: string): string {
  if (description !== description.toUpperCase()) {
    return description;
  }
  const lower = description.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
