import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyAll, classifyByKeywords } from '../lib/classify.mjs';
import { RULES_DIR, validateDataFile } from '../lib/draft.mjs';
import {
  issueLabels,
  issueTitle,
  renderIssue,
  renderPullRequest,
} from '../lib/report.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const item = (title, body = '') => ({
  id: title,
  title,
  date: '2026-12-01',
  url: 'https://example.gov.in/x.pdf',
  tag: '',
  body,
  sourceId: 's',
  sourceName: 'GST portal',
});

test('keyword fallback separates noise from possible changes', () => {
  assert.equal(
    classifyByKeywords(
      item('Advisory – Scheduled Maintenance of e-Invoice Services.')
    ).category,
    'not-relevant'
  );
  assert.equal(
    classifyByKeywords(
      item('Gross and Net GST revenue collections for November')
    ).category,
    'not-relevant'
  );
  const gstr1 = classifyByKeywords(
    item('New table 14A in GSTR-1 from January')
  );
  assert.equal(gstr1.category, 'needs-review');
  assert.equal(gstr1.area, 'gstr1-format');
  assert.equal(
    classifyByKeywords(item('Seeks to amend notification 1/2017 rates')).area,
    'gst-rates'
  );
  // Seen on the live GST portal feed (Dec 2026): both were left unflagged
  assert.equal(
    classifyByKeywords(
      item(
        'FAQs in relation to recommendations of the 57th GST Council Meeting'
      )
    ).area,
    'gst-rates'
  );
  assert.equal(
    classifyByKeywords(
      item(
        'Advisory on “Multistate Registration” Facility for GST Registration'
      )
    ).area,
    'registration'
  );
});

test('without an API key every item is classified by keywords', async () => {
  const [result] = await classifyAll([item('GSTR-3B changes')], { apiKey: '' });
  assert.equal(result.verdict.method, 'keywords');
});

test('draft validator accepts the bundled rules and rejects bad edits', () => {
  for (const file of ['rates.json', 'limits.json', 'states.json']) {
    const data = JSON.parse(readFileSync(join(repo, RULES_DIR, file), 'utf8'));
    assert.deepEqual(validateDataFile(file, data), [], file);
  }
  const slab = {
    rate: 12,
    effectiveFrom: '2017-07-01',
    effectiveTo: '2025-09-21',
    note: '',
  };
  assert.ok(validateDataFile('rates.json', [{ ...slab, rate: '12' }]).length);
  assert.ok(
    validateDataFile('rates.json', [{ ...slab, effectiveFrom: '2025-02-30' }])
      .length
  );
  assert.ok(
    validateDataFile('rates.json', [{ ...slab, effectiveTo: '2017-06-30' }])
      .length
  );
  assert.ok(validateDataFile('rates.json', [{ ...slab, extra: 1 }]).length);
  assert.ok(
    validateDataFile('rates.json', [
      slab,
      { ...slab, effectiveFrom: '2025-09-21', effectiveTo: null },
    ]).length,
    'sharing a day is an overlap'
  );
  assert.ok(
    validateDataFile('limits.json', {
      b2cl: [
        {
          value: '250000',
          effectiveFrom: '2017-07-01',
          effectiveTo: null,
          note: '',
        },
        {
          value: '100000',
          effectiveFrom: '2024-08-01',
          effectiveTo: null,
          note: '',
        },
      ],
    }).length,
    'open-ended limits overlap'
  );
  assert.ok(
    validateDataFile('limits.json', {
      b2cl: [
        {
          value: 1e5,
          effectiveFrom: '2024-08-01',
          effectiveTo: null,
          note: '',
        },
      ],
    }).length
  );
  assert.ok(validateDataFile('states.json', { 1: 'Bad' }).length);
  assert.ok(
    validateDataFile('index.ts', {}).length,
    'only data files may change'
  );
});

test('meta.json has a review date and a stale limit', () => {
  const meta = JSON.parse(
    readFileSync(join(repo, RULES_DIR, 'meta.json'), 'utf8')
  );
  assert.match(meta.lastReviewed, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(meta.staleAfterDays > 0);
});

test('issue groups items, flags CA questions and lists broken sources', () => {
  const results = [
    {
      ...item('Rate change for cement'),
      verdict: {
        method: 'claude',
        category: 'routine',
        area: 'gst-rates',
        impact: 'Cement moves to 18%.',
        maintainerAction: 'Nothing; item rates are set by users.',
        dataFiles: [],
        effectiveFrom: '2026-12-15',
        confidence: 'high',
      },
    },
    {
      ...item('Clarification on ITC for demo vehicles'),
      verdict: {
        method: 'claude',
        category: 'needs-ca',
        area: 'other',
        impact: 'Unclear.',
        maintainerAction: 'Ask CA.',
        dataFiles: [],
        effectiveFrom: '',
        confidence: 'medium',
      },
    },
    {
      ...item('Portal maintenance'),
      verdict: {
        method: 'claude',
        category: 'not-relevant',
        area: 'other',
        impact: 'None.',
        maintainerAction: 'Nothing',
        dataFiles: [],
        effectiveFrom: '',
        confidence: 'high',
      },
    },
  ];
  const body = renderIssue({
    today: '2026-12-03',
    results,
    failingSources: [
      { name: 'GST portal', url: 'https://www.gst.gov.in/', error: 'HTTP 403' },
    ],
    baselined: [],
    usedAi: true,
  });
  assert.ok(body.indexOf('Needs your CA') < body.indexOf('Routine changes'));
  assert.match(body, /<details><summary>Probably not relevant \(1\)/);
  assert.match(body, /Applies from: 2026-12-15/);
  assert.match(body, /could not read[\s\S]*HTTP 403/);
  assert.deepEqual(issueLabels(results), [
    'compliance-watch',
    'routine-compliance',
    'needs-ca',
  ]);
  assert.equal(
    issueTitle('2026-12-03', results),
    'Compliance watch 2026-12-03: 2 possibly relevant of 3 new, 1 for CA'
  );

  const pr = renderPullRequest({
    today: '2026-12-03',
    drafts: [
      {
        item: results[0],
        draft: {
          summary: 'Adds a slab',
          sourceQuote: 'rate of 18 per cent',
          doubts: '',
          changes: [{ file: 'rates.json', content: '[]' }],
        },
      },
    ],
  });
  assert.match(pr, /Review before merging/);
  assert.match(pr, /`rates\.json`/);
});

test('Claude path: structured verdicts and validated drafts (fake client)', async () => {
  const replies = [];
  const client = {
    messages: {
      create: async (request) => {
        replies.push(request);
        return {
          stop_reason: 'end_turn',
          content: [
            {
              type: 'text',
              text:
                replies.length === 1
                  ? JSON.stringify(verdict)
                  : JSON.stringify(draft),
            },
          ],
        };
      },
    },
  };
  const verdict = {
    category: 'routine',
    area: 'thresholds-limits',
    impact: 'B2CL limit drops.',
    maintainerAction: 'Update limits.json.',
    dataFiles: ['limits.json'],
    effectiveFrom: '2027-04-01',
    confidence: 'high',
  };
  const limits = JSON.parse(
    readFileSync(join(repo, RULES_DIR, 'limits.json'), 'utf8')
  );
  const current = limits.b2clInvoiceValue.at(-1);
  current.effectiveTo = '2027-03-31';
  limits.b2clInvoiceValue.push({
    value: '50000',
    effectiveFrom: '2027-04-01',
    effectiveTo: null,
    note: 'Test notification',
  });
  const draft = {
    changes: [{ file: 'limits.json', content: JSON.stringify(limits) }],
    summary: 'Lowers B2CL limit',
    sourceQuote: 'fifty thousand rupees',
    doubts: '',
  };

  const [result] = await classifyAll(
    [item('B2CL limit change', 'The limit is lowered.')],
    { client }
  );
  assert.equal(result.verdict.method, 'claude');
  assert.equal(result.verdict.category, 'routine');
  assert.equal(replies[0].output_config.format.type, 'json_schema');
  assert.match(replies[0].model, /^claude-haiku/);

  const { draftUpdate } = await import('../lib/draft.mjs');
  const { draft: out, errors } = await draftUpdate(result, repo, client);
  assert.deepEqual(errors, []);
  assert.match(replies[1].model, /^claude-sonnet/);
  assert.match(
    replies[1].messages[0].content.at(-1).text,
    /Current limits\.json/
  );
  assert.ok(
    out.changes[0].content.endsWith('}\n'),
    'reformatted as 2-space JSON'
  );

  // An overlapping draft is caught before it can reach a pull request
  limits.b2clInvoiceValue.at(-2).effectiveTo = null;
  draft.changes[0].content = JSON.stringify(limits);
  replies.length = 1;
  const { errors: bad } = await draftUpdate(result, repo, client);
  assert.ok(bad.some((e) => /overlaps/.test(e)));
});
