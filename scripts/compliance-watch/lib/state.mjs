// Remembers what each source looked like last time, so only new items are reported.

import { existsSync, readFileSync } from 'node:fs';

export const FAILURE_ALERT_AFTER = 3;
const MAX_SEEN_PER_SOURCE = 2000;

export function loadState(path) {
  if (!path || !existsSync(path)) {
    return { version: 1, sources: {} };
  }
  const state = JSON.parse(readFileSync(path, 'utf8'));
  state.sources ??= {};
  return state;
}

/** Lines in `after` that are not in `before`, and the reverse. */
export function lineDiff(before, after) {
  const old = new Set(
    before
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  );
  const now = new Set(
    after
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  );
  return {
    added: [...now].filter((line) => !old.has(line)),
    removed: [...old].filter((line) => !now.has(line)),
  };
}

/**
 * Records a successful read of a source and returns the items not seen before.
 * The first read of a source only records a baseline, so a new source does not
 * report its whole history.
 */
export function recordSuccess(state, source, items, today) {
  const previous = state.sources[source.id];
  const entry = {
    seen: { ...(previous?.seen ?? {}) },
    lastText: previous?.lastText,
    lastOk: today,
    failures: 0,
    lastError: '',
    failureAlerted: false,
  };
  const baseline = previous === undefined || previous.lastOk === undefined;
  const fresh = [];

  for (const item of items) {
    if (entry.seen[item.id]) {
      continue;
    }
    entry.seen[item.id] = today;
    if (baseline) {
      continue;
    }
    let body = item.body;
    if (source.kind === 'page-text' && entry.lastText) {
      const { added, removed } = lineDiff(entry.lastText, item.body);
      if (!added.length && !removed.length) {
        continue;
      }
      body = [
        added.length
          ? `Added or changed lines:\n${added.slice(0, 40).join('\n')}`
          : '',
        removed.length
          ? `Removed lines:\n${removed.slice(0, 40).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    }
    fresh.push({ ...item, body, sourceId: source.id, sourceName: source.name });
  }

  if (source.kind === 'page-text' && items[0]) {
    entry.lastText = items[0].body;
  }
  // Keep the newest ids so the file stays small
  const ids = Object.entries(entry.seen).sort((a, b) => (a[1] < b[1] ? 1 : -1));
  entry.seen = Object.fromEntries(ids.slice(0, MAX_SEEN_PER_SOURCE));

  state.sources[source.id] = entry;
  return { fresh, baseline };
}

/** Records a failed read; returns true the first time failures reach the alert level. */
export function recordFailure(state, source, error) {
  const entry = (state.sources[source.id] ??= { seen: {} });
  entry.failures = (entry.failures ?? 0) + 1;
  entry.lastError = String(error?.message ?? error).slice(0, 300);
  if (entry.failures >= FAILURE_ALERT_AFTER && !entry.failureAlerted) {
    entry.failureAlerted = true;
    return true;
  }
  return false;
}
