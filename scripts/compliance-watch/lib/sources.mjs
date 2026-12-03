// Reads official sources and turns each into a list of items.
// Parsing is pure (string in, items out) so tests can run on saved pages.

import { createHash } from 'node:crypto';

const USER_AGENT =
  'Mozilla/5.0 (compatible; LedraComplianceWatch/1.0; +https://github.com/codehamster69/books)';

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

const entities = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
};

export function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const num =
        code[1] === 'x' || code[1] === 'X'
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
      return Number.isFinite(num) ? String.fromCodePoint(num) : match;
    }
    return entities[code.toLowerCase()] ?? match;
  });
}

/** Visible text of an HTML fragment, whitespace collapsed. */
export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/li|\/div|\/h\d|\/tr)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim();
}

function getPath(value, path) {
  if (!path) {
    return value;
  }
  return path
    .split('.')
    .reduce(
      (current, key) => (current == null ? undefined : current[key]),
      value
    );
}

/** Converts dd/mm/yyyy or dd-mm-yyyy to yyyy-mm-dd; leaves other text alone. */
export function normalizeDate(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const match = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(value.trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : value.trim();
}

export function parseJsonList(source, text) {
  const items = getPath(JSON.parse(text), source.itemsPath);
  if (!Array.isArray(items)) {
    throw new Error(`Expected a list at "${source.itemsPath ?? '(root)'}"`);
  }
  return items.map((raw) => {
    const id = String(raw[source.idField ?? 'id']);
    const title = String(raw[source.titleField ?? 'title'] ?? '').trim();
    const link =
      (source.linkField && raw[source.linkField]) ||
      (source.linkTemplate ?? '').replace('{id}', encodeURIComponent(id));
    const body = source.bodyField
      ? htmlToText(String(raw[source.bodyField] ?? ''))
      : '';
    return {
      id,
      title,
      date: normalizeDate(raw[source.dateField ?? 'date']),
      url: link,
      tag: source.tagField ? String(raw[source.tagField] ?? '') : '',
      body,
    };
  });
}

/** Every link on the page matching linkPattern; the absolute URL is the id. */
export function parseHtmlLinks(source, html) {
  const linkPattern = new RegExp(source.linkPattern ?? '.', 'i');
  const ignore = source.ignoreTextPattern
    ? new RegExp(source.ignoreTextPattern, 'i')
    : null;
  const items = new Map();
  for (const match of html.matchAll(
    /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const href = decodeEntities(match[1].trim());
    if (/^(javascript:|mailto:|#)/i.test(href)) {
      continue;
    }
    let url;
    try {
      url = new URL(href, source.url).href;
    } catch {
      continue;
    }
    if (!linkPattern.test(url)) {
      continue;
    }
    const title = htmlToText(match[2]).replace(/\s+/g, ' ');
    if (ignore && ignore.test(`${title} ${url}`)) {
      continue;
    }
    const existing = items.get(url);
    // Pages often link one file twice ("English", "Click here"); keep the longest label
    if (!existing || title.length > existing.title.length) {
      items.set(url, {
        id: url,
        title: title || url,
        date: '',
        url,
        tag: '',
        body: '',
      });
    }
  }
  return [...items.values()];
}

/** The whole page as one item whose id is a hash of its visible text. */
export function parsePageText(source, html) {
  const ignore = new RegExp(
    source.ignorePattern ??
      '(Site )?Last Updated( on)?:?\\s*[0-9]{1,2}[-/.][0-9]{1,2}[-/.][0-9]{2,4}|Visitors:?\\s*[0-9,]+|©\\s*[0-9]{4}(-[0-9]{2,4})?',
    'gi'
  );
  const text = htmlToText(html).replace(ignore, '');
  if (text.length < 200) {
    throw new Error(
      'Page has almost no text; it may be blocked or need JavaScript'
    );
  }
  return [
    {
      id: sha256(text),
      title: `${source.name} changed`,
      date: '',
      url: source.url,
      tag: 'page change',
      body: text.slice(0, 20000),
    },
  ];
}

export function parseSource(source, text) {
  switch (source.kind) {
    case 'json-list':
      return parseJsonList(source, text);
    case 'html-links':
      return parseHtmlLinks(source, text);
    case 'page-text':
      return parsePageText(source, text);
    default:
      throw new Error(`Unknown source kind "${source.kind}"`);
  }
}

export async function fetchText(url, { timeoutMs = 45000, attempts = 2 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': USER_AGENT, accept: '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
      });
      const body = await response.text();
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      if (/<title>\s*Request Rejected\s*<\/title>/i.test(body)) {
        throw new Error(
          'Request rejected by the site firewall (often a block on non-Indian IPs)'
        );
      }
      return body;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(String(lastError?.message ?? lastError));
}

/** Downloads a PDF for the model to read; returns base64 or null. */
export async function fetchPdf(url, maxBytes = 8 * 1024 * 1024) {
  if (!/\.pdf($|\?)/i.test(url)) {
    return null;
  }
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      return null;
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (
      buffer.length > maxBytes ||
      buffer.subarray(0, 4).toString() !== '%PDF'
    ) {
      return null;
    }
    return buffer.toString('base64');
  } catch {
    return null;
  }
}
