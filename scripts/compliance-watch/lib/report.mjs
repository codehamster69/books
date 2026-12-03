// Turns a run's results into the GitHub issue and pull request text.

const CATEGORY_ORDER = ['needs-ca', 'routine', 'needs-review', 'not-relevant'];
const CATEGORY_HEADINGS = {
  'needs-ca': 'Needs your CA (legal interpretation unclear)',
  routine: 'Routine changes',
  'needs-review': 'Possibly relevant (read the source)',
  'not-relevant': 'Probably not relevant',
};

function escapeMd(text) {
  return String(text)
    .replace(/([\\`*_[\]<>|])/g, '\\$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function itemBlock(item) {
  const v = item.verdict;
  const lines = [
    `- [ ] **${escapeMd(item.title)}**${item.date ? ` (${item.date})` : ''}`,
    `  ${escapeMd(item.sourceName)}: ${item.url}`,
    `  - What it means for users: ${escapeMd(v.impact)}`,
  ];
  if (v.category !== 'not-relevant') {
    lines.push(`  - What to do in Ledra: ${escapeMd(v.maintainerAction)}`);
  }
  if (v.effectiveFrom) {
    lines.push(`  - Applies from: ${v.effectiveFrom}`);
  }
  if (v.dataFiles?.length) {
    lines.push(
      `  - Data files: ${v.dataFiles.map((f) => `\`${f}\``).join(', ')}`
    );
  }
  if (item.draftStatus) {
    lines.push(`  - Draft update: ${escapeMd(item.draftStatus)}`);
  }
  const how =
    v.method === 'claude'
      ? `AI review, ${v.confidence} confidence${
          v.readPdf ? ', read the PDF' : ''
        }`
      : 'keyword match only';
  lines.push(
    `  - Area: ${v.area} · ${how}${v.note ? ` · ${escapeMd(v.note)}` : ''}`
  );
  return lines.join('\n');
}

export function issueLabels(results) {
  const labels = new Set(['compliance-watch']);
  for (const item of results) {
    if (item.verdict.category === 'needs-ca') {
      labels.add('needs-ca');
    }
    if (item.verdict.category === 'routine') {
      labels.add('routine-compliance');
    }
  }
  return [...labels];
}

export function renderIssue({
  today,
  results,
  failingSources,
  baselined,
  usedAi,
}) {
  const relevant = results.filter(
    (item) => item.verdict.category !== 'not-relevant'
  );
  const parts = [
    `The compliance watcher checked the official GST sources on ${today}.`,
    relevant.length
      ? `**${relevant.length} of ${results.length} new updates may affect Ledra.** Tick each one once handled. Close this issue as completed when all are handled; that records ${today} as Ledra's latest compliance review.`
      : `None of the ${results.length} new updates look like they affect Ledra. Skim the titles, then close this issue as completed; that records ${today} as Ledra's latest compliance review.`,
  ];
  if (!usedAi) {
    parts.push(
      '> No `ANTHROPIC_API_KEY` secret is set, so these were sorted by keywords only and have no plain-language summaries. See `docs/COMPLIANCE_WATCH.md` to turn on AI review.'
    );
  }
  for (const category of CATEGORY_ORDER) {
    const items = results.filter((item) => item.verdict.category === category);
    if (!items.length) {
      continue;
    }
    const block = items.map(itemBlock).join('\n');
    parts.push(
      category === 'not-relevant'
        ? `<details><summary>${CATEGORY_HEADINGS[category]} (${items.length})</summary>\n\n${block}\n\n</details>`
        : `### ${CATEGORY_HEADINGS[category]}\n\n${block}`
    );
  }
  if (failingSources.length) {
    parts.push(
      `### Sources the watcher could not read\n\nThese failed on 3 runs in a row. Indian government sites often block servers outside India; see "Running from India" in \`docs/COMPLIANCE_WATCH.md\`.\n\n${failingSources
        .map((s) => `- ${escapeMd(s.name)} (${s.url}): ${escapeMd(s.error)}`)
        .join('\n')}`
    );
  }
  if (baselined.length) {
    parts.push(
      `Started watching (nothing reported on the first read): ${baselined
        .map(escapeMd)
        .join(', ')}.`
    );
  }
  parts.push(
    '_Opened by the scheduled compliance watcher (`.github/workflows/compliance-watch.yml`)._'
  );
  return parts.join('\n\n');
}

export function issueTitle(today, results) {
  const relevant = results.filter(
    (item) => item.verdict.category !== 'not-relevant'
  ).length;
  const needsCa = results.filter(
    (item) => item.verdict.category === 'needs-ca'
  ).length;
  if (!results.length) {
    return `Compliance watch ${today}: some sources can't be read`;
  }
  return `Compliance watch ${today}: ${relevant} possibly relevant of ${
    results.length
  } new${needsCa ? `, ${needsCa} for CA` : ''}`;
}

export function renderPullRequest({ today, drafts }) {
  const sections = drafts.map(({ item, draft }) =>
    [
      `### ${escapeMd(item.title)}`,
      `Source: ${item.url}`,
      `- Change: ${escapeMd(draft.summary)}`,
      draft.sourceQuote
        ? `- Source says: "${escapeMd(draft.sourceQuote)}"`
        : '',
      `- Files: ${draft.changes.map((c) => `\`${c.file}\``).join(', ')}`,
      draft.doubts ? `- **Check this:** ${escapeMd(draft.doubts)}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  );
  return [
    `Draft GST data update from the compliance watcher, ${today}. It changes only files in \`regional/in/gst-rules/\` and sets \`meta.json\` \`lastReviewed\` to ${today}.`,
    '**Review before merging.** Compare each change with the linked source. The draft passed the same rule checks as the app (no overlapping dates, valid values) and the GST rules tests.',
    ...sections,
    '_Drafted by AI; nothing merges without your approval. Pull requests opened by GitHub Actions do not start the Test workflow on their own: run it from the Actions tab, or close and reopen this PR._',
  ].join('\n\n');
}
