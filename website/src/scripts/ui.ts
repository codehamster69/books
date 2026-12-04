/** Small DOM builders shared by the portal pages. No HTML parsing anywhere. */
import { h, day } from './portal';

export type Lic = {
  id: string; key?: string | null; business_name?: string; email?: string; plan_name?: string;
  issued_date?: string; expires_date?: string | null; source?: string; renewed_by?: string | null;
  renews_id?: string | null; revoked?: boolean; revoke_reason?: string; devices?: any[];
  max_devices?: number; devices_active?: number; removals_left?: number;
};

/** A labelled input: the label wraps the control. */
export function field(label: string, control: HTMLElement, hint?: string) {
  return h('label', {}, label, hint ? h('span', { class: 'hint' }, hint) : null, control);
}

export function input(name: string, attrs: Record<string, any> = {}) {
  return h('input', { name, type: 'text', ...attrs });
}

export function select(name: string, options: [string, string][], selected?: string, attrs: Record<string, any> = {}) {
  return h('select', { name, ...attrs },
    options.map(([v, t]) => h('option', { value: v, selected: v === selected }, t)));
}

export function table(heads: string[], rows: any[][], empty = 'Nothing to show.') {
  if (!rows.length) return h('p', { class: 'muted' }, empty);
  return h('div', { class: 'scroll-x' }, h('table', { class: 't' },
    h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
}

export function pill(text: string, kind: 'ok' | 'bad' | '' = '') {
  return h('span', { class: `pill${kind ? ' pill-' + kind : ''}` }, text);
}

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Licence state for display. */
export function licStatus(l: Lic): { text: string; kind: 'ok' | 'bad' | '' ; live: boolean } {
  if (l.revoked || l.key === null) return { text: 'Withdrawn', kind: 'bad', live: false };
  if (l.renewed_by) return { text: 'Renewed, see the newer key', kind: '', live: false };
  if (l.expires_date && l.expires_date < today()) return { text: 'Expired', kind: 'bad', live: false };
  return { text: l.expires_date ? `Active until ${day(l.expires_date)}` : 'Active, no end date', kind: 'ok', live: true };
}

export function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function err(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}
