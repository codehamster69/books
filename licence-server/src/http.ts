/** Small HTTP helpers shared by the routes. */

/** An error whose message is safe to show to the person who made the request. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

const baseHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

export function json(data: unknown, status = 200, headers: HeadersInit = {}) {
  const h = new Headers(headers);
  for (const [k, v] of Object.entries(baseHeaders)) h.set(k, v);
  h.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function html(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: {
      ...baseHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    },
  });
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const MAX_BODY = 16 * 1024;

/** Reads a JSON object body, refusing anything large or not JSON. */
export async function readJson(
  request: Request
): Promise<Record<string, unknown>> {
  const type = request.headers.get('Content-Type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Send JSON.');
  }
  const text = await request.text();
  if (text.length > MAX_BODY) {
    throw new HttpError(413, 'Request too large.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text || '{}');
  } catch {
    throw new HttpError(400, 'Send valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Send a JSON object.');
  }
  return value as Record<string, unknown>;
}

/**
 * Browsers send Origin on every cross-site POST; requiring our own origin
 * (plus JSON bodies and SameSite cookies) stops other sites from acting with
 * a signed-in person's session.
 */
export function checkSameOrigin(request: Request, url: URL) {
  if (request.headers.get('Origin') !== url.origin) {
    throw new HttpError(403, 'Request refused (wrong origin).');
  }
}

// ---------- input checks ----------

export function text(
  body: Record<string, unknown>,
  name: string,
  opts: {
    min?: number;
    max: number;
    pattern?: RegExp;
    label?: string;
    /** Allow line breaks (addresses, notes). Other control characters never. */
    multiline?: boolean;
  }
): string {
  const raw = body[name];
  const value = typeof raw === 'string' ? raw.trim() : raw == null ? '' : null;
  const label = opts.label ?? name;
  if (value === null) {
    throw new HttpError(400, `${label} must be text.`);
  }
  if (value.length < (opts.min ?? 0)) {
    throw new HttpError(
      400,
      value ? `${label} is too short.` : `${label} is required.`
    );
  }
  if (value.length > opts.max) {
    throw new HttpError(400, `${label} is too long.`);
  }
  // Keeps headers, emails and invoices free of injected lines.
  const control = opts.multiline
    ? /[\u0000-\u0009\u000b-\u001f\u007f]/
    : /[\u0000-\u001f\u007f]/;
  if (control.test(value)) {
    throw new HttpError(400, `${label} has characters that aren't allowed.`);
  }
  if (value && opts.pattern && !opts.pattern.test(value)) {
    throw new HttpError(400, `${label} is not valid.`);
  }
  return value;
}

export const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const PHONE = /^[6-9]\d{9}$/;
export const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const STATE_CODE = /^(0[1-9]|[12]\d|3[0-8]|97)$/;
export const ID = /^[A-Za-z0-9]{6,40}$/;

export function email(body: Record<string, unknown>, name = 'email') {
  return text(body, name, {
    min: 3,
    max: 254,
    pattern: EMAIL,
    label: 'Email',
  }).toLowerCase();
}

export function int(
  body: Record<string, unknown>,
  name: string,
  min: number,
  max: number
): number {
  const value = body[name];
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new HttpError(
      400,
      `${name} must be a whole number from ${min} to ${max}.`
    );
  }
  return value;
}

export function num(
  body: Record<string, unknown>,
  name: string,
  min: number,
  max: number
): number {
  const value = body[name];
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    throw new HttpError(400, `${name} must be a number from ${min} to ${max}.`);
  }
  return value;
}

/**
 * The visitor's IP address, for rate limits. Vercel sets x-real-ip and
 * overwrites x-forwarded-for, so a client can't choose its own.
 */
export function clientIp(request: Request): string {
  return (
    request.headers.get('x-real-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

/** "ra***@gmail.com": enough for a buyer to recognise, no more. */
export function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 2)}***@${domain ?? ''}`;
}

/**
 * The part of an address that identifies one customer for rate limits:
 * an IPv6 /64 (what one connection usually gets), or the whole IPv4.
 */
export function rateKey(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::')
    ? [
        ...left,
        ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'),
        ...right,
      ]
    : left;
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
