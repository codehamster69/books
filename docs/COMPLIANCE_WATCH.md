# Compliance watcher

Indian GST rules change often. Ledra has no team to track them, so a scheduled
GitHub Action does the tracking and the maintainer only reviews what it finds.

## What it does

Every day at 08:00 IST, `.github/workflows/compliance-watch.yml`:

1. Reads the official sources in `scripts/compliance-watch/sources.json`: the
   GST portal's news and advisories feed, the CBIC GST site, the GST Council
   site, the e-invoice portal, and the offline tool download pages.
2. Compares them with what it saw last time (kept on the `compliance-watch-state`
   branch) and keeps only new items. The first read of a source only records a
   baseline.
3. Sorts each new item as **routine**, **needs CA** or **not relevant**, with a
   plain-language note on what it means for Ledra users and what to change.
4. For routine items that change `rates.json`, `limits.json` or `states.json`,
   drafts the change, checks it with the same rules the app uses, runs the GST
   tests, and opens a pull request. **Nothing merges on its own.**
5. Opens one issue per run listing the new items, labelled `compliance-watch`,
   plus `needs-ca` or `routine-compliance` where they apply.

A source that fails on 3 runs in a row is listed in the next issue.

## What the maintainer does

- **Routine items:** check the draft pull request against the linked source and
  merge it, or make the change by hand. Most items need no change at all.
- **Needs CA items:** ask a chartered accountant; these involve legal
  interpretation the watcher should not guess.
- When every item in an issue is handled, **close it as completed**.
  `.github/workflows/compliance-review-date.yml` then keeps one pull request
  open that moves `lastReviewed` in `regional/in/gst-rules/meta.json` to the
  date of that issue. Merge it with each release. Close issues oldest first.
- Close an issue as "not planned" if you didn't review it; the date then stays.

## The in-app warning

`meta.json` holds `lastReviewed` and `staleAfterDays` (60). GST reports always
show "GST rules checked against official sources up to <date>". Once the review
is more than 60 days old, the dashboard and GST reports warn that the rules may
be out of date and ask users to update Ledra or confirm rates on the portal.
This protects users if the project goes quiet: an old install warns by itself.

## Setup

Everything is optional except the first step.

1. **Let Actions open pull requests:** Settings > Actions > General > Workflow
   permissions: choose "Read and write permissions" and tick "Allow GitHub
   Actions to create and approve pull requests". Without it the watcher still
   opens issues and notes that the draft could not be opened.
2. **AI review (bring your own key):** add a repository secret
   `ANTHROPIC_API_KEY`. Without it the watcher sorts items by keywords and
   writes no summaries or drafts, at no cost.
   - Triage uses `claude-haiku-5-5` (cheap, one call per new item); drafting
     uses `claude-sonnet-5-5` (only for routine data-file changes). Override
     with repository variables `COMPLIANCE_TRIAGE_MODEL` and
     `COMPLIANCE_DRAFT_MODEL`.
   - Expect a few new items a day, so a few cents a month.

### Running from India

Some government sites block servers outside India, which is where GitHub's
runners are. If the issue lists sources it can't read:

- Add a [self-hosted runner](https://docs.github.com/en/actions/hosting-your-own-runners)
  on a machine in India (it only runs this job), and set the repository variable
  `COMPLIANCE_WATCH_RUNNER` to its label, for example `self-hosted`. On a
  public repository, first set Settings > Actions > General > "Require approval
  for all external contributors", because a pull request could otherwise edit a
  workflow to run on your machine.
- Or run it by hand from any machine in India, then paste `watch-out/issue.md`
  into a new issue:

  ```sh
  cd scripts/compliance-watch && npm ci
  node watch.mjs --state ../../watch-state/state.json --out ../../watch-out
  ```

## Adding or fixing a source

Edit `scripts/compliance-watch/sources.json`. Kinds:

- `json-list`: a JSON feed. Set `itemsPath`, `idField`, `titleField`,
  `dateField`, and optionally `bodyField`, `tagField`, `linkTemplate`.
- `html-links`: every new link on a page matching `linkPattern` is a new item.
  `ignoreTextPattern` drops noise such as vacancy notices.
- `page-text`: any change to the page's visible text is one item, reported as
  the lines that changed. Used for offline tool versions.

Tests: `cd scripts/compliance-watch && npm test`.

## Known gaps

- CBIC's own notification database (`taxinformation.cbic.gov.in`) has a JSON
  API, but it returned server errors when this was built, so it isn't a source
  yet. CBIC's GST site and the GST portal news cover most of the same updates.
- The e-way bill portal isn't watched; its advisories also appear in GST portal news.
- Item-wise HSN rate changes are not data in Ledra (users set item rates), so the
  watcher reports them for users but never drafts them.
