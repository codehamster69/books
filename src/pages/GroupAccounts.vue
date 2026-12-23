<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Group Accounts`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-6xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5 text-sm">
          <p>
            {{
              t`See the Profit and Loss and Balance Sheet of several companies together. In each of the other companies, open this page and save its figures, then add those files here.`
            }}
          </p>
          <p :class="noteClass">
            {{
              t`Each company is counted in full (100%). If your companies have to file consolidated financial statements, a chartered accountant has to prepare them.`
            }}
          </p>
          <p :class="noteClass">
            {{
              t`A figures file holds account totals, and the names and GSTIN or PAN of customers and suppliers with their totals. Give it only to people who may see these.`
            }}
          </p>
          <div class="mt-3 flex flex-wrap gap-3">
            <Button :disabled="busy" @click="saveFigures">
              {{ t`Save this company's figures` }}
            </Button>
            <Button :disabled="busy" @click="addFile">
              {{ t`Add a figures file` }}
            </Button>
          </div>
          <ul class="mt-3 flex flex-col gap-1">
            <li v-if="thisFile">
              <label class="inline-flex items-center gap-2">
                <input v-model="state.includeThis" type="checkbox" />
                {{ t`Include this company` }}:
                <span class="font-semibold">{{ thisFile.company.name }}</span>
              </label>
            </li>
            <li
              v-for="(f, i) in state.files"
              :key="i"
              class="flex flex-wrap items-center gap-2"
            >
              <span class="font-semibold">{{ f.data.company.name }}</span>
              <span class="break-all text-gray-600 dark:text-gray-400">
                {{ t`saved on ${date(f.data.exportedAt)}` }} ·
                {{ f.fileName }}
              </span>
              <button class="link" @click="state.files.splice(i, 1)">
                {{ t`Remove` }}
              </button>
            </li>
          </ul>
          <p v-if="errorMessage" :class="errorClass" role="alert">
            {{ errorMessage }}
          </p>
        </section>

        <section class="py-5">
          <div class="flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`From month` }}
              <input v-model="state.from" type="month" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`To month` }}
              <input v-model="state.to" type="month" :class="inputClass" />
            </label>
            <button
              v-for="v in views"
              :key="v.value"
              class="btn border text-sm px-3 h-8"
              :class="
                view === v.value ? 'btn-primary is-active' : 'border-line'
              "
              :aria-pressed="view === v.value"
              @click="view = v.value"
            >
              {{ v.label }}
            </button>
          </div>
          <p v-if="view === 'balanceSheet'" :class="noteClass">
            {{ t`The Balance Sheet is as at the end of the "To" month.` }}
          </p>
          <p v-if="computation.error" :class="errorClass" role="alert">
            {{ computation.error }}
          </p>
          <ul v-if="result?.warnings.length" class="mt-3 text-sm" role="status">
            <li v-for="(w, i) in result.warnings" :key="i">{{ w }}</li>
          </ul>
        </section>

        <section v-if="result" class="py-5">
          <div class="flex flex-wrap items-center gap-3">
            <p class="flex-1 text-sm font-semibold">{{ getOwnUseNote() }}</p>
            <Button @click="exportExcel">{{ t`Export Excel` }}</Button>
            <Button @click="exportCsv">{{ t`Export CSV` }}</Button>
          </div>
          <div class="mt-3 overflow-x-auto rounded-md border border-line">
            <table class="w-full whitespace-nowrap text-sm">
              <thead class="border-b border-line">
                <tr>
                  <th
                    v-for="(h, i) in getHeader(result.companies)"
                    :key="i"
                    scope="col"
                    class="px-3 py-2"
                    :class="i ? 'text-end' : 'text-start'"
                  >
                    {{ h }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(row, i) in result[view]"
                  :key="i"
                  :class="{
                    'border-y border-line font-semibold': row.kind === 'total',
                  }"
                >
                  <th
                    scope="row"
                    class="px-3 py-1 text-start"
                    :class="
                      row.kind === 'account' ||
                      (row.kind === 'group' && row.depth)
                        ? 'font-normal'
                        : 'font-semibold'
                    "
                    :style="{ paddingInlineStart: `${row.depth + 0.75}rem` }"
                  >
                    {{ row.label }}
                  </th>
                  <td
                    v-for="(value, j) in row.values"
                    :key="j"
                    class="px-3 py-1 text-end tabular-nums"
                  >
                    {{ money(value) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="result" class="py-5 text-sm">
          <h2 class="font-semibold">{{ t`Inter-company eliminations` }}</h2>
          <p :class="noteClass">
            {{
              t`Dealings between these companies are found by the GSTIN or PAN on the customer or supplier. Only the amount that both books agree on is removed.`
            }}
          </p>
          <p :class="noteClass">
            {{
              t`Profit on goods bought from a group company and not yet sold is not removed automatically. Add a manual elimination for it.`
            }}
          </p>
          <p v-if="!result.suggestions.length" class="mt-3">
            {{ t`No dealings between these companies were found.` }}
          </p>
          <ul class="mt-3 flex flex-col gap-3">
            <li v-for="s in result.suggestions" :key="s.id">
              <label class="flex items-start gap-2">
                <input
                  type="checkbox"
                  class="mt-1"
                  :checked="s.on"
                  :disabled="!s.matched"
                  @change="toggle(s.id)"
                />
                <span>
                  <span class="font-semibold">{{ describe(s).title }}</span>
                  <span class="block">{{ describe(s).detail }}</span>
                  <span class="block">
                    {{ t`Amount that can be removed: ${money(s.matched)}` }}
                    <template v-if="s.sellerAmount !== s.buyerAmount">
                      · {{ difference(s) }}
                    </template>
                  </span>
                  <span v-if="s.buyerStock" class="block">
                    {{
                      t`${
                        result.companies[s.buyer]
                      }'s books put goods worth ${money(s.buyerStock)} from ${
                        result.companies[s.seller]
                      } into stock, not into expenses, so that part of the sale is not removed.`
                    }}
                  </span>
                </span>
              </label>
            </li>
          </ul>

          <h3 class="mt-5 font-semibold">{{ t`Manual elimination` }}</h3>
          <ul class="mt-2 flex flex-col gap-1">
            <li
              v-for="(line, i) in state.manual"
              :key="i"
              class="flex flex-wrap items-center gap-2"
            >
              <span>
                {{
                  t`Debit ${accountLabel(line.debit)}, credit ${accountLabel(
                    line.credit
                  )}: ${money(line.amount)}`
                }}
                {{ line.note }}
              </span>
              <button class="link" @click="state.manual.splice(i, 1)">
                {{ t`Remove` }}
              </button>
            </li>
          </ul>
          <div class="mt-2 flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1">
              {{ t`Account to debit` }}
              <select v-model="draft.debit" :class="inputClass">
                <option v-for="a in accounts" :key="a.key" :value="a.key">
                  {{ a.label }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Account to credit` }}
              <select v-model="draft.credit" :class="inputClass">
                <option v-for="a in accounts" :key="a.key" :value="a.key">
                  {{ a.label }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Amount` }}
              <input
                v-model="draft.amount"
                inputmode="decimal"
                :class="inputClass"
              />
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Note` }}
              <input v-model="draft.note" type="text" :class="inputClass" />
            </label>
            <Button :disabled="!canAdd" @click="addManual">
              {{ t`Add` }}
            </Button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import { DateTime } from 'luxon';
import {
  consolidate,
  formatAmount,
  listAccounts,
  Suggestion,
} from 'reports/GroupAccounts/consolidate';
import {
  describeSuggestion,
  getHeader,
  getOwnUseNote,
  getStatementMatrix,
} from 'reports/GroupAccounts/exportRows';
import {
  buildGroupFile,
  GroupFile,
  parseGroupFile,
} from 'reports/GroupAccounts/groupFile';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { groupAccounts as state } from 'src/utils/groupAccounts';
import { backendMessage } from 'src/utils/session';
import { getSavePath } from 'src/utils/ui';
import { generateCSV, guardFormulas } from 'utils/csvParser';
import { generateXLSX } from 'utils/xlsx';
import { computed, markRaw, onActivated, reactive, ref, shallowRef } from 'vue';

type View = 'profitAndLoss' | 'balanceSheet';

const inputClass = 'h-8 field-box px-3 bg-transparent dark:text-gray-100';
const noteClass = 'mt-2 text-gray-600 dark:text-gray-400';
const errorClass = 'mt-3 text-sm text-red-600 dark:text-red-400';
const views: { value: View; label: string }[] = [
  { value: 'profitAndLoss', label: t`Profit and Loss` },
  { value: 'balanceSheet', label: t`Balance Sheet` },
];

const view = ref<View>('profitAndLoss');
const thisFile = shallowRef<GroupFile>();
const errorMessage = ref('');
const busy = ref(false);
const draft = reactive({ debit: '', credit: '', amount: '', note: '' });

const files = computed(() => [
  ...(state.includeThis && thisFile.value ? [thisFile.value] : []),
  ...state.files.map((f) => f.data),
]);

const computation = computed(() => {
  if (!files.value.length || !state.from || !state.to) {
    return { result: undefined, error: '' };
  }

  try {
    const result = consolidate(files.value, {
      from: state.from,
      to: state.to,
      off: new Set(state.off),
      manual: state.manual,
    });
    return { result, error: '' };
  } catch (err) {
    return { result: undefined, error: backendMessage(err) };
  }
});
const result = computed(() => computation.value.result);
const accounts = computed(() => listAccounts(files.value));

const canAdd = computed(
  () =>
    !!draft.debit &&
    !!draft.credit &&
    draft.debit !== draft.credit &&
    /^\d+(\.\d{1,2})?$/.test(draft.amount.trim()) &&
    Number(draft.amount) > 0
);

function money(value: bigint | string) {
  const text = typeof value === 'string' ? value : formatAmount(value);
  return fyo.format(fyo.pesa(text), 'Currency');
}

const date = (iso: string) => fyo.format(new Date(iso), 'Date');

const describe = (s: Suggestion) =>
  describeSuggestion(s, result.value!.companies, money);

function difference(s: Suggestion) {
  const gap = s.sellerAmount - s.buyerAmount;
  return t`The two books differ by ${money(gap < 0n ? -gap : gap)}.`;
}

const accountLabel = (key: string) =>
  accounts.value.find((a) => a.key === key)?.label ?? '?';

function toggle(id: string) {
  const at = state.off.indexOf(id);
  if (at === -1) {
    state.off.push(id);
  } else {
    state.off.splice(at, 1);
  }
}

function addManual() {
  state.manual.push({ ...draft, amount: draft.amount.trim() });
  draft.amount = '';
  draft.note = '';
}

async function run(action: () => Promise<void>) {
  busy.value = true;
  errorMessage.value = '';
  try {
    await action();
  } catch (err) {
    errorMessage.value = backendMessage(err);
  } finally {
    busy.value = false;
  }
}

async function refresh() {
  await run(async () => {
    thisFile.value = markRaw(await buildGroupFile(fyo));
    const now = DateTime.now();
    const start = thisFile.value.company.fiscalYearStart.slice(5, 7) || '04';
    const year = now.month >= Number(start) ? now.year : now.year - 1;
    state.from ||= `${year}-${start}`;
    state.to ||= now.toFormat('yyyy-MM');
  });
}

async function addFile() {
  await run(async () => {
    const { canceled, success, name, data } = await ipc.selectFile({
      title: t`Select a group figures file`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled) return;
    if (!success) throw new Error(t`Could not read the selected file.`);

    const parsed = parseGroupFile(new TextDecoder().decode(data));
    state.files.push({ fileName: name, data: markRaw(parsed) });
  });
}

async function save(name: string, extension: string, data: () => unknown) {
  await run(async () => {
    const { canceled, filePath } = await getSavePath(name, extension);
    if (canceled || !filePath) return;
    await ipc.saveData((await data()) as string | Uint8Array, filePath);
  });
}

async function saveFigures() {
  const company = fyo.singles.AccountingSettings?.companyName as string;
  await save(`${company} group figures`, 'json', async () =>
    JSON.stringify(await buildGroupFile(fyo))
  );
}

async function exportExcel() {
  const r = result.value!;
  const eliminations = [
    ...r.suggestions.map((s) => {
      const { title, detail } = describeSuggestion(s, r.companies, money);
      return [title, detail, money(s.on ? s.matched : 0n)];
    }),
    ...state.manual.map((line) => [
      t`Debit ${accountLabel(line.debit)}, credit ${accountLabel(line.credit)}`,
      line.note,
      money(line.amount),
    ]),
    ...r.warnings.map((w) => [w]),
  ];
  await save('Group Accounts', 'xlsx', () =>
    generateXLSX([
      ...views.map((v) => ({
        name: v.label,
        rows: getStatementMatrix(r.companies, r[v.value], true),
      })),
      {
        name: t`Eliminations`,
        rows: [
          [getOwnUseNote()],
          [t`Elimination`, t`Details`, t`Amount removed`],
          ...eliminations,
        ],
      },
    ])
  );
}

async function exportCsv() {
  const r = result.value!;
  const matrix = getStatementMatrix(r.companies, r[view.value]);
  await save('Group Accounts', 'csv', () => generateCSV(guardFormulas(matrix)));
}

// The page is kept alive, so this also runs on the first visit.
onActivated(refresh);
</script>
