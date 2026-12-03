#!/usr/bin/env node
// Compliance watcher: reads official GST sources, finds updates not seen before,
// sorts them, drafts data-file updates for routine ones, and writes the text for
// a GitHub issue and pull request into --out. It never pushes or merges anything;
// the workflow decides what to open, and the maintainer approves every change.
//
// Usage: node watch.mjs --state state.json --out out/ [--repo ../..] [--today yyyy-mm-dd]
//                       [--fixtures dir] [--no-draft]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { classifyAll } from './lib/classify.mjs';
import { applyDraft, draftUpdate } from './lib/draft.mjs';
import {
  issueLabels,
  issueTitle,
  renderIssue,
  renderPullRequest,
} from './lib/report.mjs';
import { fetchText, parseSource } from './lib/sources.mjs';
import { loadState, recordFailure, recordSuccess } from './lib/state.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const { values: args } = parseArgs({
  options: {
    sources: { type: 'string', default: join(here, 'sources.json') },
    state: { type: 'string', default: 'compliance-watch-state.json' },
    out: { type: 'string', default: 'compliance-watch-out' },
    repo: { type: 'string', default: resolve(here, '..', '..') },
    today: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    fixtures: { type: 'string' },
    'no-draft': { type: 'boolean', default: false },
  },
});

const today = args.today;
const { sources } = JSON.parse(readFileSync(args.sources, 'utf8'));
const state = loadState(args.state);
mkdirSync(args.out, { recursive: true });

async function readSource(source) {
  if (args.fixtures) {
    return readFileSync(join(args.fixtures, `${source.id}.txt`), 'utf8');
  }
  return fetchText(source.url);
}

const fresh = [];
const failingSources = [];
const baselined = [];
let okCount = 0;

for (const source of sources) {
  try {
    const items = parseSource(source, await readSource(source));
    const result = recordSuccess(state, source, items, today);
    okCount++;
    if (result.baseline) {
      baselined.push(source.name);
    }
    fresh.push(...result.fresh);
    console.log(
      `${source.id}: ${items.length} items, ${result.fresh.length} new${
        result.baseline ? ' (baseline)' : ''
      }`
    );
  } catch (error) {
    const alert = recordFailure(state, source, error);
    console.log(`${source.id}: failed (${error.message})`);
    if (alert) {
      failingSources.push({
        name: source.name,
        url: source.url,
        error: state.sources[source.id].lastError,
      });
    }
  }
}

const usedAi = Boolean(process.env.ANTHROPIC_API_KEY);
const results = await classifyAll(fresh);

// Draft data-file updates for routine items, one after another on the same files
const drafts = [];
if (usedAi && !args['no-draft']) {
  for (const item of results) {
    const { category, dataFiles } = item.verdict;
    if (category !== 'routine' || !dataFiles?.length) {
      continue;
    }
    try {
      const { draft, errors } = await draftUpdate(item, args.repo);
      if (errors.length) {
        item.draftStatus = `not proposed, the draft failed checks: ${errors
          .slice(0, 3)
          .join('; ')}`;
      } else if (!draft.changes.length) {
        item.draftStatus = `no change proposed. ${draft.doubts}`;
      } else {
        applyDraft(args.repo, draft, today);
        drafts.push({ item, draft });
        item.draftStatus = 'included in the draft pull request.';
      }
    } catch (error) {
      item.draftStatus = `drafting failed (${String(
        error?.message ?? error
      ).slice(0, 120)})`;
    }
  }
}

const summary = {
  today,
  sourcesRead: okCount,
  sourcesTotal: sources.length,
  newItems: results.length,
  drafts: drafts.length,
  usedAi,
};

if (results.length || failingSources.length) {
  writeFileSync(join(args.out, 'issue-title.txt'), issueTitle(today, results));
  writeFileSync(
    join(args.out, 'issue.md'),
    renderIssue({ today, results, failingSources, baselined, usedAi })
  );
  writeFileSync(
    join(args.out, 'issue-labels.txt'),
    issueLabels(results).join(',')
  );
}
if (drafts.length) {
  writeFileSync(
    join(args.out, 'pr-title.txt'),
    `GST data update from compliance watch ${today}`
  );
  writeFileSync(join(args.out, 'pr.md'), renderPullRequest({ today, drafts }));
}
writeFileSync(
  join(args.out, 'results.json'),
  JSON.stringify({ summary, results }, null, 2)
);

if (!existsSync(dirname(resolve(args.state)))) {
  mkdirSync(dirname(resolve(args.state)), { recursive: true });
}
writeFileSync(args.state, `${JSON.stringify(state, null, 1)}\n`);
console.log(JSON.stringify(summary));
