/**
 * Shared helpers for the portal pages (login, buy, account, reseller,
 * admin). Rules: build DOM with `h()` so text from the server is never
 * parsed as HTML; talk to the server only through `api()`.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/**
 * A hint, kept in this browser, that the visitor is signed in, so the
 * header can show Account and Sign out on every page without a server
 * call. The server still decides on each request; this only picks links.
 */
const SESSION_HINT = 'ledra.signedIn';
export function rememberSession(me: { isAdmin?: boolean } | null) {
  try {
    if (me) localStorage.setItem(SESSION_HINT, me.isAdmin ? 'admin' : 'user');
    else localStorage.removeItem(SESSION_HINT);
  } catch {
    // storage blocked: the header just keeps "Sign in"
  }
  document.dispatchEvent(new CustomEvent('ledra:session'));
}
export function sessionHint(): '' | 'user' | 'admin' {
  try {
    const v = localStorage.getItem(SESSION_HINT);
    return v === 'admin' || v === 'user' ? v : '';
  } catch {
    return '';
  }
}

/** Like api(), but null instead of a trip to sign-in when not signed in. */
export async function apiIfSignedIn<T = any>(path: string): Promise<T | null> {
  const response = await fetch(path, { credentials: 'same-origin' });
  if (response.status === 401) {
    rememberSession(null);
    return null;
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok && path === '/api/me') rememberSession(data);
  if (!response.ok) {
    throw new ApiError(response.status, data.error ?? `Request failed (${response.status}).`, data);
  }
  return data as T;
}

/** JSON call to the portal API on this same site. */
export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const response = await fetch(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let data: any = {};
  try {
    data = await response.json();
  } catch {
    // not JSON
  }
  if (response.status === 401 && !data.needTotp && !path.startsWith('/api/auth/')) {
    rememberSession(null);
    toLogin();
  }
  if (response.ok && path === '/api/me' && body === undefined) rememberSession(data);
  if (path === '/api/auth/logout') rememberSession(null);
  if (!response.ok) {
    throw new ApiError(response.status, data.error ?? `Request failed (${response.status}).`, data);
  }
  return data as T;
}

/** Sends the visitor to sign in, coming back here afterwards. */
export function toLogin(): never {
  const next = location.pathname + location.search;
  location.href = `/login?next=${encodeURIComponent(next)}`;
  throw new Error('redirecting');
}

/** Only same-site paths are followed after sign-in. */
export function safeNext(value: string | null, fallback = '/account'): string {
  if (!value) return fallback;
  try {
    // Resolve the way the browser will (it strips tabs and newlines), then
    // insist on our own origin.
    const url = new URL(value, location.origin);
    if (url.origin !== location.origin) return fallback;
    // "/.//evil.com" resolves to the path "//evil.com", another site.
    if (url.pathname.startsWith('//')) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

/** Creates an element. Strings become text nodes, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'href' || k === 'src' || k === 'action') {
      const s = String(v);
      // Block javascript: and data: URLs.
      if (/^(https?:|\/|#|mailto:)/i.test(s)) el.setAttribute(k, s);
    } else if (v === true) {
      el.setAttribute(k, '');
    } else {
      el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

/** Replaces the contents of an element. */
export function mount(el: Element, ...children: Child[]) {
  el.replaceChildren();
  append(el, children);
}

/** 707882 -> "₹7,078.82" (Indian grouping). */
export function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function date(ms: number | null | undefined): string {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "2027-12-03" -> "3 Dec 2027". */
export function day(iso: string | null | undefined): string {
  if (!iso) return 'No end date';
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Message area: role=status so screen readers announce it. */
export function notice(el: Element, message: string, kind: 'ok' | 'error' | 'info' = 'info') {
  el.className = `notice notice-${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.textContent = message;
}

/** Wraps a form submit: disables the button, shows errors in `out`. */
export function onSubmit(
  form: HTMLFormElement,
  out: Element,
  handler: (data: Record<string, string>) => Promise<void>
) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector<HTMLButtonElement>('button[type=submit], button:not([type])');
    const data = Object.fromEntries(
      [...new FormData(form).entries()].map(([k, v]) => [k, String(v).trim()])
    );
    if (button) button.disabled = true;
    out.textContent = '';
    try {
      await handler(data);
    } catch (error) {
      if ((error as Error).message !== 'redirecting') {
        notice(out, (error as Error).message, 'error');
      }
    } finally {
      if (button) button.disabled = false;
    }
  });
}

export async function copy(text: string, button: HTMLElement) {
  try {
    await navigator.clipboard.writeText(text);
    const before = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = before), 1500);
  } catch {
    // Clipboard blocked: the text is selectable on the page anyway.
  }
}

/** Opens the payment window for an order the server created. */
export async function startCheckout(checkout: Record<string, any>, orderId: string) {
  const done = `/thanks?order=${encodeURIComponent(orderId)}`;
  if (checkout.provider === 'razorpay') {
    await loadScript('https://checkout.razorpay.com/v1/checkout.js');
    await new Promise<void>((resolve, reject) => {
      const rzp = new (window as any).Razorpay({
        key: checkout.key,
        order_id: checkout.order_id,
        amount: checkout.amount,
        currency: checkout.currency,
        name: 'Ledra',
        description: checkout.description,
        image: `${location.origin}/app-icon.svg`,
        prefill: checkout.prefill,
        theme: { color: '#0E7C66' },
        // The server confirms the payment with Razorpay itself; the
        // browser's word is never taken for it.
        handler: () => {
          location.href = done;
          resolve();
        },
        modal: {
          ondismiss: () => reject(new Error('Payment window closed. You have not been charged.')),
        },
      });
      rzp.open();
    });
    throw new Error('redirecting');
  }
  if (checkout.provider === 'cashfree') {
    await loadScript('https://sdk.cashfree.com/js/v3/cashfree.js');
    const cashfree = (window as any).Cashfree({ mode: checkout.mode });
    await cashfree.checkout({ paymentSessionId: checkout.paymentSessionId, redirectTarget: '_self' });
    return;
  }
  if (checkout.provider === 'fake') {
    await api(checkout.url, {});
    location.href = done;
    throw new Error('redirecting');
  }
  throw new Error('This payment method is not available.');
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the payment page. Check your connection.'));
    document.head.appendChild(s);
  });
}

export const STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab',
  '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram',
  '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep',
  '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh',
  '38': 'Ladakh', '97': 'Other Territory',
};
