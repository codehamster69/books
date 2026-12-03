// Drafts updates to Ledra's GST data files for routine changes, then checks the
// draft against the same rules the app enforces. A draft is only a proposal: it
// goes into a pull request that the maintainer must review and merge.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { DATA_FILES, textOf } from './classify.mjs';
import { fetchPdf } from './sources.mjs';

export const RULES_DIR = 'regional/in/gst-rules';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value) {
  if (typeof value !== 'string' || !DATE.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function checkPeriod(entry, where, errors) {
  if (!isDate(entry.effectiveFrom)) {
    errors.push(`${where}.effectiveFrom must be a yyyy-mm-dd date`);
  }
  if (entry.effectiveTo !== null && !isDate(entry.effectiveTo)) {
    errors.push(`${where}.effectiveTo must be a date or null`);
  }
  if (entry.effectiveTo !== null && entry.effectiveFrom > entry.effectiveTo) {
    errors.push(`${where} ends before it starts`);
  }
  if (typeof entry.note !== 'string') {
    errors.push(`${where}.note must be text`);
  }
}

function overlaps(a, b) {
  return (
    (a.effectiveTo === null || b.effectiveFrom <= a.effectiveTo) &&
    (b.effectiveTo === null || a.effectiveFrom <= b.effectiveTo)
  );
}

/** Mirrors validateGstRules in regional/in/gst-rules/index.ts. */
export function validateDataFile(file, data) {
  const errors = [];
  if (file === 'rates.json') {
    if (!Array.isArray(data)) {
      return ['rates.json must be a list'];
    }
    data.forEach((entry, index) => {
      const where = `rates[${index}]`;
      const keys = Object.keys(entry ?? {})
        .sort()
        .join();
      if (keys !== 'effectiveFrom,effectiveTo,note,rate') {
        errors.push(
          `${where} must have exactly rate, effectiveFrom, effectiveTo and note`
        );
        return;
      }
      if (
        typeof entry.rate !== 'number' ||
        !Number.isFinite(entry.rate) ||
        entry.rate < 0
      ) {
        errors.push(`${where}.rate must be a number of 0 or more`);
      }
      checkPeriod(entry, where, errors);
      data.slice(0, index).forEach((prior, priorIndex) => {
        if (prior.rate === entry.rate && overlaps(prior, entry)) {
          errors.push(
            `${where} overlaps rates[${priorIndex}] for ${entry.rate}%`
          );
        }
      });
    });
  } else if (file === 'limits.json') {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return ['limits.json must be an object of lists'];
    }
    for (const [name, list] of Object.entries(data)) {
      if (!Array.isArray(list) || !list.length) {
        errors.push(`limits.${name} must be a non-empty list`);
        continue;
      }
      list.forEach((entry, index) => {
        const where = `limits.${name}[${index}]`;
        if (
          typeof entry.value !== 'string' ||
          !/^\d+(\.\d+)?$/.test(entry.value)
        ) {
          errors.push(
            `${where}.value must be a decimal number written as text`
          );
        }
        checkPeriod(entry, where, errors);
        list.slice(0, index).forEach((prior, priorIndex) => {
          if (overlaps(prior, entry)) {
            errors.push(`${where} overlaps limits.${name}[${priorIndex}]`);
          }
        });
      });
    }
  } else if (file === 'states.json') {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return ['states.json must be an object'];
    }
    for (const [code, name] of Object.entries(data)) {
      if (
        !/^\d{2}$/.test(code) ||
        typeof name !== 'string' ||
        name.length < 2
      ) {
        errors.push(`Invalid state entry for code "${code}"`);
      }
    }
  } else {
    errors.push(`${file} is not a file the watcher may change`);
  }
  return errors;
}

const DRAFT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['changes', 'summary', 'sourceQuote', 'doubts'],
  properties: {
    changes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'content'],
        properties: {
          file: { type: 'string', enum: DATA_FILES },
          content: { type: 'string' },
        },
      },
    },
    summary: { type: 'string' },
    sourceQuote: { type: 'string' },
    doubts: { type: 'string' },
  },
};

const DRAFT_SYSTEM = `You update the GST data files of Ledra, an Indian accounting app, to match one official update.

Rules:
- Change only what the update requires. Never delete history: to end a rule, set its effectiveTo to the day before the new rule starts, and add the new rule with its effectiveFrom.
- Keep the file's existing formatting style: 2-space JSON, same key order, one entry per object.
- Put the notification number or advisory name in the new entry's "note".
- Return each changed file's complete new content as a JSON string in "content".
- "sourceQuote" is a short exact quote (under 30 words) from the update that justifies the change.
- If the update does not clearly require a change to these files, return no changes and explain in "doubts". Write anything you are unsure about in "doubts"; otherwise "".`;

export function draftModel() {
  return process.env.COMPLIANCE_DRAFT_MODEL || 'claude-sonnet-5-5';
}

export function readDataFile(repoRoot, file) {
  return readFileSync(join(repoRoot, RULES_DIR, file), 'utf8');
}

/** Asks Claude for a draft and validates it. Returns { draft, errors }. */
export async function draftUpdate(
  item,
  repoRoot,
  client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
) {
  const files = item.verdict.dataFiles.filter((file) =>
    DATA_FILES.includes(file)
  );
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
      `Update: ${item.title}`,
      `Link: ${item.url}`,
      item.body ? `Text:\n${item.body.slice(0, 20000)}` : '',
      `Reviewer's note: ${item.verdict.maintainerAction}`,
      ...files.map(
        (file) => `Current ${file}:\n${readDataFile(repoRoot, file)}`
      ),
    ]
      .filter(Boolean)
      .join('\n\n'),
  });

  const message = await client.messages.create({
    model: draftModel(),
    max_tokens: 16000,
    system: DRAFT_SYSTEM,
    output_config: {
      effort: 'high',
      format: { type: 'json_schema', schema: DRAFT_SCHEMA },
    },
    messages: [{ role: 'user', content }],
  });
  if (
    message.stop_reason === 'refusal' ||
    message.stop_reason === 'max_tokens'
  ) {
    return {
      draft: null,
      errors: [`Model stopped early: ${message.stop_reason}`],
    };
  }
  const draft = JSON.parse(textOf(message));
  const errors = [];
  for (const change of draft.changes) {
    let data;
    try {
      data = JSON.parse(change.content);
    } catch {
      errors.push(`${change.file} is not valid JSON`);
      continue;
    }
    errors.push(...validateDataFile(change.file, data));
    change.content = `${JSON.stringify(data, null, 2)}\n`;
  }
  return { draft, errors };
}

/** Writes a validated draft and stamps the review date. */
export function applyDraft(repoRoot, draft, today) {
  for (const change of draft.changes) {
    writeFileSync(join(repoRoot, RULES_DIR, change.file), change.content);
  }
  stampReviewDate(repoRoot, today);
}

export function stampReviewDate(repoRoot, today) {
  const path = join(repoRoot, RULES_DIR, 'meta.json');
  const meta = JSON.parse(readFileSync(path, 'utf8'));
  meta.lastReviewed = today;
  writeFileSync(path, `${JSON.stringify(meta, null, 2)}\n`);
}
