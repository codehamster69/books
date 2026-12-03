import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const watch = fileURLToPath(new URL('../watch.mjs', import.meta.url));

test('end to end: baseline, then an issue for new items and a failing source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-'));
  const fixtures = join(dir, 'fixtures');
  execFileSync('mkdir', ['-p', fixtures]);
  writeFileSync(
    join(dir, 'sources.json'),
    JSON.stringify({
      sources: [
        {
          id: 'news',
          name: 'News',
          kind: 'json-list',
          url: 'https://x/',
          itemsPath: 'data',
          linkTemplate: 'https://x/{id}',
        },
        {
          id: 'down',
          name: 'Down site',
          kind: 'html-links',
          url: 'https://y/',
        },
      ],
    })
  );
  const feed = (items) =>
    JSON.stringify({
      data: items.map(([id, title]) => ({ id, title, date: '01/12/2026' })),
    });
  const run = () =>
    execFileSync(
      process.execPath,
      [
        watch,
        '--sources',
        join(dir, 'sources.json'),
        '--state',
        join(dir, 'state.json'),
        '--out',
        join(dir, 'out'),
        '--fixtures',
        fixtures,
        '--today',
        '2026-12-03',
      ],
      {
        env: { ...process.env, ANTHROPIC_API_KEY: '' },
        encoding: 'utf8',
      }
    );

  writeFileSync(join(fixtures, 'news.txt'), feed([[1, 'Old advisory']]));
  run();
  assert.ok(
    !existsSync(join(dir, 'out', 'issue.md')),
    'baseline run opens no issue'
  );

  writeFileSync(
    join(fixtures, 'news.txt'),
    feed([
      [1, 'Old advisory'],
      [2, 'Changes in GSTR-1 table 12'],
      [3, 'Scheduled maintenance'],
    ])
  );
  run();
  run(); // third failure of the missing "down" fixture triggers the alert
  const issue = readFileSync(join(dir, 'out', 'issue.md'), 'utf8');
  assert.match(issue, /Down site/);
  const results = JSON.parse(
    readFileSync(join(dir, 'out', 'results.json'), 'utf8')
  );
  assert.equal(
    results.summary.newItems,
    0,
    'items were reported on the previous run'
  );
  assert.equal(results.summary.usedAi, false);
  const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.equal(state.sources.down.failures, 3);
  assert.ok(state.sources.news.seen['2']);
});
