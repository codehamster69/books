<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Bank Reconciliation`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <h2 class="font-semibold">{{ t`1. Bank account` }}</h2>
          <div class="mt-2 flex flex-wrap items-center gap-3">
            <select
              v-model="account"
              :disabled="busy"
              class="
                h-8
                rounded-md
                border
                px-2
                bg-transparent
                dark:border-gray-700 dark:text-gray-100 dark:bg-gray-900
              "
              @change="onAccountChange"
            >
              <option value="">{{ t`Select account` }}</option>
              <option v-for="a in accounts" :key="a" :value="a">
                {{ a }}
              </option>
            </select>
            <Button @click="routeTo('/report/BankReconciliation')">
              {{ t`View reconciliation report` }}
            </Button>
          </div>
        </section>

        <section v-if="account" class="py-5">
          <h2 class="font-semibold">{{ t`2. Statement file` }}</h2>
          <div class="mt-2 flex flex-wrap items-center gap-3">
            <Button :disabled="busy" @click="pickFile">
              {{ fileName ? t`Change file` : t`Choose file (.csv or .xlsx)` }}
            </Button>
            <span v-if="fileName" class="break-all text-sm">{{
              fileName
            }}</span>
          </div>
          <div v-if="downloads.length" class="mt-4 text-sm">
            <h3 class="font-medium">{{ t`Found in your Downloads` }}</h3>
            <ul class="mt-1 divide-y dark:divide-gray-800">
              <li
                v-for="d in downloads"
                :key="d.path"
                class="flex flex-wrap items-center gap-3 py-2"
              >
                <span class="break-all">{{ d.name }}</span>
                <span class="text-gray-600 dark:text-gray-400">
                  {{ d.fromDate }} to {{ d.toDate }} ·
                  {{
                    d.newLines
                      ? t`${d.newLines} new of ${d.lines} lines`
                      : t`already imported`
                  }}
                </span>
                <Button
                  v-if="d.newLines"
                  :disabled="busy"
                  @click="useDownload(d)"
                >
                  {{ t`Use this file` }}
                </Button>
              </li>
            </ul>
          </div>
          <p v-if="skippedLines" class="mt-3 text-sm text-gray-600">
            {{
              t`${skippedLines} lines are already in earlier statements of this account and will be skipped.`
            }}
          </p>
          <p v-if="parseError" class="mt-3 text-sm text-red-600">
            {{ parseError }}
          </p>

          <div v-if="parsed" class="mt-4 space-y-3 text-sm">
            <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <dt class="text-gray-600 dark:text-gray-400">{{ t`Lines` }}</dt>
                <dd>{{ parsed.lines.length }}</dd>
              </div>
              <div>
                <dt class="text-gray-600 dark:text-gray-400">
                  {{ t`Date range` }}
                </dt>
                <dd>
                  {{ parsed.fromDate ?? '-' }} to {{ parsed.toDate ?? '-' }}
                </dd>
              </div>
              <div v-if="parsed.openingBalance !== undefined">
                <dt class="text-gray-600 dark:text-gray-400">
                  {{ t`Opening balance` }}
                </dt>
                <dd>{{ parsed.openingBalance }}</dd>
              </div>
              <div v-if="parsed.closingBalance !== undefined">
                <dt class="text-gray-600 dark:text-gray-400">
                  {{ t`Closing balance` }}
                </dt>
                <dd>{{ parsed.closingBalance }}</dd>
              </div>
            </dl>
            <div v-if="parsed.warnings.length">
              <h3 class="font-medium">{{ t`Warnings` }}</h3>
              <ul class="list-disc pl-5 text-gray-700 dark:text-gray-300">
                <li v-for="(w, i) in parsed.warnings" :key="i">{{ w }}</li>
              </ul>
            </div>
            <Button
              :disabled="busy || !parsed.lines.length"
              @click="importAndMatch"
            >
              {{ t`Import and match` }}
            </Button>
          </div>
        </section>

        <section v-if="account" class="py-5">
          <h2 class="font-semibold">{{ t`Earlier statements` }}</h2>
          <div class="mt-2 flex flex-wrap items-center gap-3">
            <span v-if="!statements.length" class="text-sm text-gray-600">
              {{ t`No statements for this account.` }}
            </span>
            <select
              v-else
              :value="doc?.name ?? ''"
              :disabled="busy"
              class="
                h-8
                rounded-md
                border
                px-2
                bg-transparent
                dark:border-gray-700 dark:text-gray-100 dark:bg-gray-900
              "
              @change="onOpenStatement"
            >
              <option value="">{{ t`Open a statement` }}</option>
              <option v-for="s in statements" :key="s.name" :value="s.name">
                {{ s.name }} ({{ s.fromDate }} - {{ s.toDate }})
              </option>
            </select>
          </div>
        </section>

        <section v-if="doc" class="py-5">
          <h2 class="font-semibold">{{ t`Match transactions` }}</h2>
          <div class="my-3 flex flex-wrap items-center gap-3">
            <Button :disabled="busy" @click="suggest">
              {{ t`Suggest matches` }}
            </Button>
            <Button :disabled="busy" @click="save">{{ t`Save` }}</Button>
          </div>
          <table class="w-full text-sm" :data-v="version">
            <thead>
              <tr class="text-left text-gray-600 dark:text-gray-400">
                <th class="py-1 pr-3">{{ t`Date` }}</th>
                <th class="py-1 pr-3">{{ t`Description` }}</th>
                <th class="py-1 pr-3">{{ t`Reference` }}</th>
                <th class="py-1 pr-3 text-right">{{ t`Amount` }}</th>
                <th class="py-1 pl-3">{{ t`Matched entry` }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(line, i) in rows"
                :key="i"
                class="border-t dark:border-gray-800"
              >
                <td class="py-1 pr-3 whitespace-nowrap">
                  {{ fyo.format(line.date, 'Date') }}
                </td>
                <td class="py-1 pr-3">{{ line.description }}</td>
                <td class="py-1 pr-3">{{ line.reference }}</td>
                <td class="py-1 pr-3 text-right whitespace-nowrap">
                  {{ fyo.format(line.amount, 'Currency') }}
                </td>
                <td class="py-1 pl-3">
                  <template v-if="line.matchedName">
                    <button
                      class="underline"
                      @click="openMatched(line.matchedType, line.matchedName)"
                    >
                      {{ line.matchedName }}
                    </button>
                    <button
                      class="ml-3 text-gray-600 dark:text-gray-400"
                      @click="setMatch(i, '')"
                    >
                      {{ t`Remove` }}
                    </button>
                  </template>
                  <select
                    v-else
                    class="
                      h-7
                      rounded-md
                      border
                      px-1
                      bg-transparent
                      dark:border-gray-700 dark:text-gray-100 dark:bg-gray-900
                    "
                    @change="setMatch(i, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">{{ t`Unmatched` }}</option>
                    <option
                      v-for="c in candidatesFor(line)"
                      :key="key(c)"
                      :value="key(c)"
                    >
                      {{ c.referenceName }} ({{ c.date }} {{ c.party }})
                    </option>
                  </select>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import type { Doc } from 'fyo/model/doc';
import { DateTime } from 'luxon';
import type { Money } from 'pesa';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import { openQuickEdit, routeTo, selectBinaryFile } from 'src/utils/ui';
import { onMounted, ref, shallowRef } from 'vue';
import type { BankBookEntry } from '../../reports/BankReconciliation/types';
import { parseStatement } from '../../importers/bank/parseStatement';
import type { SavedLine } from '../../importers/bank/downloads';
import { keepNewLines } from '../../importers/bank/downloads';
import { parseCSV } from '../../utils/csvParser';
import { parseXLSX } from '../../utils/xlsx';

type Parsed = ReturnType<typeof parseStatement>;
type StatementRow = {
  name: string;
  fromDate: string;
  toDate: string;
};
type LineView = {
  date: Date;
  description: string;
  reference: string;
  amount: unknown;
  matchedType?: string;
  matchedName?: string;
};

const accounts = ref<string[]>([]);
const account = ref('');
const busy = ref(false);
const fileName = ref('');
const parseError = ref('');
const parsed = shallowRef<Parsed | null>(null);
const statements = ref<StatementRow[]>([]);
const doc = shallowRef<Doc | null>(null);
const entries = shallowRef<BankBookEntry[]>([]);
const rows = shallowRef<LineView[]>([]);
const version = ref(0);
const skippedLines = ref(0);
type DownloadView = {
  path: string;
  name: string;
  lines: number;
  newLines: number;
  fromDate?: string;
  toDate?: string;
};
const downloads = ref<DownloadView[]>([]);

onMounted(async () => {
  const raw = await fyo.db.getAllRaw('Account', {
    fields: ['name'],
    filters: { accountType: 'Bank', isGroup: false },
  });
  accounts.value = raw.map((r) => String(r.name));
});

function key(e: { referenceType: string; referenceName: string }) {
  return `${e.referenceType}\u0000${e.referenceName}`;
}

function toast(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  showToast({ type: 'error', message, duration: 'very_long' });
}

async function onAccountChange() {
  doc.value = null;
  rows.value = [];
  parsed.value = null;
  fileName.value = '';
  parseError.value = '';
  skippedLines.value = 0;
  await loadStatements();
  await scanDownloads();
}

/** Lines in this account's saved statements, to skip repeats. */
async function getSavedLines(): Promise<SavedLine[]> {
  const saved: SavedLine[] = [];
  for (const { name } of statements.value) {
    const statement = await fyo.doc.getDoc('BankStatement', name);
    for (const line of (statement.lines ?? []) as Doc[]) {
      saved.push({
        date: localDate(line.date as Date | undefined),
        amount: (line.amount as Money).float,
        reference: line.reference as string | undefined,
        description: line.description as string | undefined,
      });
    }
  }
  return saved;
}

function localDate(date?: Date) {
  return date ? DateTime.fromJSDate(date).toISODate() ?? '' : '';
}

async function readMatrix(name: string, data: Uint8Array) {
  return name.toLowerCase().endsWith('.xlsx')
    ? await parseXLSX(data)
    : parseCSV(new TextDecoder('utf-8').decode(data));
}

/** Statement files in Downloads, with how many lines are new. */
async function scanDownloads() {
  downloads.value = [];
  if (!account.value) {
    return;
  }
  const forAccount = account.value;
  try {
    const files = await ipc.listDownloads();
    const saved = await getSavedLines();
    const found: DownloadView[] = [];
    for (const file of files.slice(0, 20)) {
      const data = await ipc.readDownload(file.path);
      if (!data) {
        continue;
      }
      try {
        const statement = parseStatement(await readMatrix(file.name, data));
        if (!statement.lines.length) {
          continue;
        }
        found.push({
          path: file.path,
          name: file.name,
          lines: statement.lines.length,
          newLines: keepNewLines(statement, saved).lines.length,
          fromDate: statement.fromDate,
          toDate: statement.toDate,
        });
      } catch {
        // Not a bank statement.
      }
    }
    if (account.value === forAccount) {
      downloads.value = found;
    }
  } catch {
    downloads.value = [];
  }
}

async function useDownload(file: DownloadView) {
  const data = await ipc.readDownload(file.path);
  if (!data) {
    parseError.value = t`Could not read the file.`;
    return;
  }
  await setParsed(file.name, data);
}

async function setParsed(name: string, data: Uint8Array) {
  parseError.value = '';
  parsed.value = null;
  skippedLines.value = 0;
  fileName.value = name;
  try {
    const statement = parseStatement(await readMatrix(name, data));
    const fresh = keepNewLines(statement, await getSavedLines());
    skippedLines.value = statement.lines.length - fresh.lines.length;
    parsed.value = fresh;
  } catch (error) {
    parseError.value =
      error instanceof Error ? error.message : t`Could not read the file.`;
  }
}

async function loadStatements() {
  if (!account.value) {
    statements.value = [];
    return;
  }

  const raw = await fyo.db.getAllRaw('BankStatement', {
    fields: ['name', 'fromDate', 'toDate'],
    filters: { account: account.value },
    orderBy: 'toDate',
  });
  statements.value = raw.map((r) => ({
    name: String(r.name),
    fromDate: String(r.fromDate ?? ''),
    toDate: String(r.toDate ?? ''),
  }));
}

async function pickFile() {
  const { data, name, filePath } = await selectBinaryFile([
    { name: 'CSV or Excel', extensions: ['csv', 'xlsx'] },
  ]);
  if (!data || !name || !filePath) {
    return;
  }
  await setParsed(name, data);
}

async function importAndMatch() {
  const p = parsed.value;
  if (!p || !account.value) {
    return;
  }

  busy.value = true;
  try {
    const toDate = (d?: string) => (d ? new Date(d + 'T00:00:00') : undefined);
    const lines = p.lines.map((l) => ({
      date: toDate(l.date),
      description: l.description,
      reference: l.reference,
      amount: fyo.pesa(l.amount),
      balance: l.balance !== undefined ? fyo.pesa(l.balance) : undefined,
    }));
    const statement = fyo.doc.getNewDoc('BankStatement', {
      account: account.value,
      fromDate: toDate(p.fromDate),
      toDate: toDate(p.toDate),
      openingBalance:
        p.openingBalance !== undefined ? fyo.pesa(p.openingBalance) : undefined,
      closingBalance:
        p.closingBalance !== undefined ? fyo.pesa(p.closingBalance) : undefined,
      fileName: fileName.value,
      lines,
    });
    await (
      statement as Doc & { suggestMatches(): Promise<number> }
    ).suggestMatches();
    await statement.sync();
    await show(statement);
    parsed.value = null;
    skippedLines.value = 0;
    await loadStatements();
    await scanDownloads();
  } catch (error) {
    toast(error);
  } finally {
    busy.value = false;
  }
}

async function onOpenStatement(event: Event) {
  const name = (event.target as HTMLSelectElement).value;
  if (!name) {
    return;
  }

  busy.value = true;
  try {
    await show(await fyo.doc.getDoc('BankStatement', name));
  } catch (error) {
    toast(error);
  } finally {
    busy.value = false;
  }
}

async function show(statement: Doc) {
  doc.value = statement;
  const toDate = DateTime.fromJSDate(statement.toDate as Date)
    .plus({ days: 5 })
    .toISODate();
  entries.value = await fyo.db.getBankBookEntries({
    account: statement.account as string,
    toDate,
  });
  refresh();
}

function refresh() {
  const lines = (doc.value?.lines ?? []) as LineView[];
  rows.value = lines.slice();
  version.value += 1;
}

function candidatesFor(line: LineView): BankBookEntry[] {
  const used = new Set(
    rows.value
      .filter((l) => l.matchedName)
      .map((l) =>
        key({ referenceType: l.matchedType!, referenceName: l.matchedName! })
      )
  );
  return entries.value.filter(
    (e) =>
      !e.clearedOn &&
      !used.has(key(e)) &&
      fyo.pesa(e.amount).eq(fyo.pesa(line.amount as string))
  );
}

async function setMatch(index: number, value: string) {
  const line = (doc.value?.lines as Doc[] | undefined)?.[index];
  if (!line) {
    return;
  }

  const [type, name] = value ? value.split('\u0000') : ['', ''];
  await line.set('matchedType', type || null);
  await line.set('matchedName', name || null);
  refresh();
}

async function suggest() {
  if (!doc.value) {
    return;
  }

  busy.value = true;
  try {
    const count = await (
      doc.value as Doc & { suggestMatches(): Promise<number> }
    ).suggestMatches();
    await doc.value.sync();
    refresh();
    showToast({ type: 'success', message: t`${count} matches suggested` });
  } catch (error) {
    toast(error);
  } finally {
    busy.value = false;
  }
}

async function save() {
  if (!doc.value) {
    return;
  }

  busy.value = true;
  try {
    await doc.value.sync();
    refresh();
    showToast({ type: 'success', message: t`Statement saved` });
  } catch (error) {
    toast(error);
  } finally {
    busy.value = false;
  }
}

async function openMatched(schemaName?: string, name?: string) {
  if (!schemaName || !name) {
    return;
  }

  try {
    await openQuickEdit({ doc: await fyo.doc.getDoc(schemaName, name) });
  } catch (error) {
    toast(error);
  }
}
</script>
