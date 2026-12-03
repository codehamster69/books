import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FAILURE_ALERT_AFTER,
  recordFailure,
  recordSuccess,
} from '../lib/state.mjs';

const source = { id: 's', name: 'Source', kind: 'html-links' };
const item = (id) => ({ id, title: id, date: '', url: id, tag: '', body: '' });

test('first read is a silent baseline, later reads report only new items', () => {
  const state = { sources: {} };
  let result = recordSuccess(
    state,
    source,
    [item('a'), item('b')],
    '2026-12-01'
  );
  assert.equal(result.baseline, true);
  assert.deepEqual(result.fresh, []);

  result = recordSuccess(state, source, [item('a'), item('c')], '2026-12-02');
  assert.equal(result.baseline, false);
  assert.deepEqual(
    result.fresh.map((i) => i.id),
    ['c']
  );
  assert.equal(result.fresh[0].sourceName, 'Source');

  result = recordSuccess(state, source, [item('c')], '2026-12-03');
  assert.deepEqual(result.fresh, []);
});

test('a page change reports the lines that changed', () => {
  const page = { id: 'p', name: 'Page', kind: 'page-text' };
  const state = { sources: {} };
  const v = (id, body) => ({
    id,
    title: 'Page changed',
    date: '',
    url: 'u',
    tag: '',
    body,
  });
  recordSuccess(state, page, [v('h1', 'Tool\nVersion V3.2.4')], '2026-12-01');
  const { fresh } = recordSuccess(
    state,
    page,
    [v('h2', 'Tool\nVersion V3.2.5')],
    '2026-12-02'
  );
  assert.equal(fresh.length, 1);
  assert.match(fresh[0].body, /Added or changed lines:\nVersion V3\.2\.5/);
  assert.match(fresh[0].body, /Removed lines:\nVersion V3\.2\.4/);
  assert.equal(
    state.sources.p.lastText,
    'Tool\nVersion V3.2.5',
    'keeps the full page, not the diff'
  );
  const next = recordSuccess(
    state,
    page,
    [v('h3', 'Tool\nVersion V3.2.6')],
    '2026-12-03'
  );
  assert.match(next.fresh[0].body, /Removed lines:\nVersion V3\.2\.5/);
});

test('repeated failures alert once, and a success resets them', () => {
  const state = { sources: {} };
  const alerts = [];
  for (let i = 0; i < FAILURE_ALERT_AFTER + 2; i++) {
    alerts.push(recordFailure(state, source, new Error('HTTP 403')));
  }
  assert.deepEqual(alerts, [false, false, true, false, false]);
  assert.equal(state.sources.s.lastError, 'HTTP 403');

  // A source that never succeeded is still baselined on its first good read
  const { baseline } = recordSuccess(state, source, [item('a')], '2026-12-05');
  assert.equal(baseline, true);
  assert.equal(state.sources.s.failures, 0);
});
