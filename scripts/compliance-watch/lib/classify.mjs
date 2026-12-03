// Sorts new items into routine / needs-ca / not-relevant and writes a plain-language
// impact note. Uses Claude when ANTHROPIC_API_KEY is set; otherwise falls back to
// keyword rules so the watcher still works with no key and no cost.

import Anthropic from '@anthropic-ai/sdk';
import { fetchPdf } from './sources.mjs';

export const DATA_FILES = ['rates.json', 'limits.json', 'states.json'];
export const AREAS = [
  'gst-rates',
  'thresholds-limits',
  'state-codes',
  'gstr1-format',
  'gstr3b-format',
  'gstr2b-ims',
  'annual-return',
  'e-invoice',
  'e-way-bill',
  'hsn-sac',
  'registration',
  'refunds-payments',
  'procedure-only',
  'other',
];

const IRRELEVANT =
  /\b(scheduled maintenance|downtime|revenue collection|vacancy|appointment of|recruitment|tender|newsletter|hindi version|tribunal member|deputation|transfer posting|central excise|service tax|customs|hsns cess|principal place of business|cancellation of registration|refund application|RFD-\d+|two factor|2FA|biometric)\b/i;

const RELEVANT = [
  [
    /\brates?\b|\bslabs?\b|\btariff\b|GST Council|council meeting/i,
    'gst-rates',
  ],
  [
    /\bthreshold|\blimit\b|aggregate turnover|\bAATO\b|\bB2CL\b/i,
    'thresholds-limits',
  ],
  [/\bstate code|union territor|\bplace of supply\b/i, 'state-codes'],
  [/\bGSTR-?1\b|\bIFF\b|offline tool|returns offline/i, 'gstr1-format'],
  [/\bGSTR-?3B\b/i, 'gstr3b-format'],
  [/\bGSTR-?2B\b|\bIMS\b|invoice management/i, 'gstr2b-ims'],
  [/\bGSTR-?9C?\b|annual return/i, 'annual-return'],
  [/e-?invoice|\bIRN\b|\bIRP\b/i, 'e-invoice'],
  [/e-?way ?bill/i, 'e-way-bill'],
  [/\bHSN\b|\bSAC\b/i, 'hsn-sac'],
  [/\bregistration\b|\bGSTIN\b/i, 'registration'],
  [
    /\bnotification\b|\bcircular\b|\bschema\b|\bjson\b|\bversion\b|\bamendment\b/i,
    'other',
  ],
];

/** Keyword-only classification, used when no API key is configured. */
export function classifyByKeywords(item) {
  const text = `${item.title} ${item.tag} ${item.body.slice(0, 1500)}`;
  // Judge noise by the title alone: bodies mention portal steps all the time
  if (IRRELEVANT.test(`${item.title} ${item.tag}`)) {
    return {
      method: 'keywords',
      category: 'not-relevant',
      area: 'other',
      impact:
        'Looks unrelated to how Ledra calculates or files GST (keyword match).',
      maintainerAction: 'Glance at the title; close if unrelated.',
      dataFiles: [],
      confidence: 'low',
    };
  }
  const hit = RELEVANT.find(([pattern]) => pattern.test(text));
  return {
    method: 'keywords',
    category: hit ? 'needs-review' : 'not-relevant',
    area: hit ? hit[1] : 'other',
    impact: hit
      ? 'May affect Ledra. No AI summary is available because no API key is set, so read the source.'
      : 'No keywords about rates, returns, invoicing or registration; probably unrelated to Ledra.',
    maintainerAction: hit
      ? 'Read the source and decide.'
      : 'Glance at the title; close if unrelated.',
    dataFiles: [],
    confidence: 'low',
  };
}

const TRIAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'category',
    'area',
    'impact',
    'maintainerAction',
    'dataFiles',
    'effectiveFrom',
    'confidence',
  ],
  properties: {
    category: { type: 'string', enum: ['routine', 'needs-ca', 'not-relevant'] },
    area: { type: 'string', enum: AREAS },
    impact: { type: 'string' },
    maintainerAction: { type: 'string' },
    dataFiles: { type: 'array', items: { type: 'string', enum: DATA_FILES } },
    effectiveFrom: { type: 'string' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
  },
};

const TRIAGE_SYSTEM = `You review official Indian GST updates (CBIC notifications and circulars, GSTN advisories, GST Council recommendations, offline tool and e-invoice changes) for Ledra, a free desktop accounting app for small Indian businesses.

Ledra keeps its GST rules as data files:
- rates.json: GST rate slabs with effectiveFrom/effectiveTo dates (whole-slab changes only, not item-wise HSN rates)
- limits.json: thresholds such as the B2CL invoice value
- states.json: state and UT codes
Ledra also generates GSTR-1 and GSTR-3B JSON for the offline upload, e-invoice and e-way bill JSON, and reads GSTR-2B JSON.

Classify one update:
- "routine": it clearly changes something Ledra implements (a slab, a threshold, a state code, a return or e-invoice field or JSON format, a filing due date shown to users) and the change is unambiguous.
- "needs-ca": it may affect Ledra but applying it needs legal interpretation (conditional applicability, retrospective effect, unclear scope, classification questions, conflicting with earlier rules).
- "not-relevant": portal maintenance, revenue figures, procedures done only on the portal, other taxes, personnel matters.

Write "impact" for Ledra's users in plain English, at most 70 words, no legal jargon: what changes for them and from when. Write "maintainerAction" for Ledra's solo maintainer, at most 40 words: what to change in Ledra, or "Nothing". List "dataFiles" only when one of the three files must change. "effectiveFrom" is the yyyy-mm-dd date the change applies from, or "" if unknown. Use confidence "low" when you only saw a title.`;

export function triageModel() {
  return process.env.COMPLIANCE_TRIAGE_MODEL || 'claude-haiku-5-5';
}

function textOf(message) {
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

export async function classifyWithClaude(client, item) {
  const pdf = item.body ? null : await fetchPdf(item.url);
  const content = [];
  if (pdf) {
    content.push({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: pdf },
    });
  }
  content.push({
    type: 'text',
    text: [
      `Source: ${item.sourceName}`,
      `Title: ${item.title}`,
      item.date ? `Published: ${item.date}` : '',
      item.tag ? `Section: ${item.tag}` : '',
      `Link: ${item.url}`,
      item.body
        ? `Text:\n${item.body.slice(0, 12000)}`
        : pdf
        ? 'The PDF above is the update.'
        : 'Only the title is available.',
    ]
      .filter(Boolean)
      .join('\n'),
  });

  const message = await client.messages.create({
    model: triageModel(),
    max_tokens: 2000,
    system: TRIAGE_SYSTEM,
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: TRIAGE_SCHEMA },
    },
    messages: [{ role: 'user', content }],
  });
  if (
    message.stop_reason === 'refusal' ||
    message.stop_reason === 'max_tokens'
  ) {
    throw new Error(`Model stopped early: ${message.stop_reason}`);
  }
  return {
    method: 'claude',
    readPdf: Boolean(pdf),
    ...JSON.parse(textOf(message)),
  };
}

/** Classifies every item; never throws, so one bad item can't stop the run. */
export async function classifyAll(
  items,
  {
    apiKey = process.env.ANTHROPIC_API_KEY,
    client = apiKey ? new Anthropic({ apiKey }) : null,
  } = {}
) {
  const results = [];
  for (const item of items) {
    let verdict;
    if (client) {
      try {
        verdict = await classifyWithClaude(client, item);
      } catch (error) {
        verdict = {
          ...classifyByKeywords(item),
          note: `AI review failed (${String(error?.message ?? error).slice(
            0,
            120
          )}); used keywords instead.`,
        };
      }
    } else {
      verdict = classifyByKeywords(item);
    }
    results.push({ ...item, verdict });
  }
  return results;
}

export { textOf };
