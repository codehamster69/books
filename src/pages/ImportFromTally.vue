<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="isBusy ? t`Import from Busy` : t`Import from Tally`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section v-if="isBusy" class="py-5">
          <h2 class="font-semibold">{{ t`1. Select Busy company data` }}</h2>
          <p class="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {{
              t`Choose the db1YYYY.bds files from the company folder in Busy's DATA folder (one file per financial year), or a Busy backup zip.`
            }}
          </p>
          <div class="mt-2 flex flex-wrap items-center gap-3">
            <Button :disabled="busy" @click="pickBusy">
              {{ mastersFile ? t`Change Busy data` : t`Choose Busy data` }}
            </Button>
            <span v-if="mastersFile" class="break-all text-sm">
              {{ mastersFile.name }}
            </span>
          </div>
          <ul
            v-if="mastersFile?.data.warnings?.length"
            class="mt-2 ms-4 list-disc text-sm"
          >
            <li v-for="warning in mastersFile.data.warnings" :key="warning">
              {{ warning }}
            </li>
          </ul>
        </section>

        <template v-else>
          <section class="py-5">
            <h2 class="font-semibold">{{ t`1. Select masters XML` }}</h2>
            <div class="mt-2 flex flex-wrap items-center gap-3">
              <Button :disabled="busy" @click="pickFile('masters')">
                {{
                  mastersFile ? t`Change masters file` : t`Choose masters file`
                }}
              </Button>
              <span v-if="mastersFile" class="break-all text-sm">
                {{ mastersFile.name }}
              </span>
            </div>
          </section>

          <section class="py-5">
            <h2 class="font-semibold">
              {{ t`2. Select vouchers XML (optional)` }}
            </h2>
            <div class="mt-2 flex flex-wrap items-center gap-3">
              <Button
                :disabled="busy || !mastersFile"
                @click="pickFile('vouchers')"
              >
                {{
                  vouchersFile
                    ? t`Change vouchers file`
                    : t`Choose vouchers file`
                }}
              </Button>
              <span v-if="vouchersFile" class="break-all text-sm">
                {{ vouchersFile.name }}
              </span>
              <Button
                v-if="vouchersFile"
                :disabled="busy"
                @click="removeVouchers"
              >
                {{ t`Remove` }}
              </Button>
            </div>
          </section>
        </template>

        <section class="py-5">
          <h2 class="font-semibold">
            {{ isBusy ? t`2. Preview` : t`3. Preview` }}
          </h2>
          <div class="my-3 flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ isBusy ? t`Compare balances on` : t`Tally export end date` }}
              <input
                type="date"
                :value="toDate"
                :disabled="busy || !mastersFile"
                class="
                  h-8
                  rounded-md
                  border
                  px-2
                  bg-transparent
                  dark:border-gray-700 dark:text-gray-100
                "
                @input="setReconciliationDate"
              />
            </label>
            <Button
              :disabled="busy || !mastersFile || !toDate"
              @click="run(true)"
            >
              {{ t`Preview import` }}
            </Button>
          </div>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{
              isBusy
                ? t`Ledra compares each ledger's closing balance with Busy's on this date.`
                : t`Use the end date of the Tally export to compare closing balances.`
            }}
          </p>

          <div v-if="preview && mastersFile" class="mt-4 space-y-3 text-sm">
            <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div v-for="[label, count] in masterCounts" :key="label">
                <dt class="text-gray-600 dark:text-gray-400">{{ label }}</dt>
                <dd class="text-lg font-semibold tabular-nums">{{ count }}</dd>
              </div>
            </dl>
            <div v-if="voucherTypes.length">
              <h3 class="font-semibold">{{ t`Vouchers by type` }}</h3>
              <ul class="mt-1">
                <li v-for="[type, count] in voucherTypes" :key="type">
                  {{ type || t`Unspecified` }} ({{ count }})
                </li>
              </ul>
            </div>
            <p>
              {{
                t`${preview.vouchers.created} new vouchers, ${preview.vouchers.skippedExisting} already imported, ${preview.vouchers.skipped.length} skipped.`
              }}
            </p>
            <p v-if="!hasNewEntries(preview)" role="status">
              {{ t`Nothing new to import.` }}
            </p>
            <details v-if="preview.vouchers.skipped.length">
              <summary class="cursor-pointer">
                {{ t`Skipped vouchers` }}
              </summary>
              <ul class="mt-1 ms-4">
                <li
                  v-for="(voucher, index) in preview.vouchers.skipped"
                  :key="index"
                >
                  {{ voucher.number || voucher.guid || t`Unnumbered` }}
                  ({{ voucher.type }}) — {{ voucher.reason }}
                </li>
              </ul>
            </details>
            <details v-if="fallbacks.length" open>
              <summary class="cursor-pointer">
                {{
                  t`${fallbacks.length} vouchers will fall back to Journal Entry`
                }}
              </summary>
              <ul class="mt-1 ms-4">
                <li v-for="voucher in fallbacks" :key="voucher.guid">
                  {{ voucher.number || voucher.guid }} ({{ voucher.type }}) —
                  {{ voucher.reason }}
                </li>
              </ul>
            </details>
            <ul v-if="preview.masters.warnings.length" class="list-disc ps-4">
              <li
                v-for="(warning, index) in preview.masters.warnings"
                :key="index"
              >
                {{ warning }}
              </li>
            </ul>
          </div>
        </section>

        <section class="py-5">
          <h2 class="font-semibold">
            {{ isBusy ? t`3. Import` : t`4. Import` }}
          </h2>
          <Button
            class="mt-2"
            type="primary"
            :disabled="busy || (!preview && !result)"
            @click="run(false)"
          >
            {{
              result
                ? t`Run import again`
                : isBusy
                ? t`Import from Busy`
                : t`Import from Tally`
            }}
          </Button>
          <div
            v-if="working"
            class="mt-3 flex items-center gap-3"
            role="status"
          >
            <progress class="w-28" :aria-label="working" />
            <span class="text-sm">{{ working }}</span>
          </div>
          <p
            v-if="errorMessage"
            class="mt-3 text-sm text-red-600 dark:text-red-400"
            role="alert"
          >
            {{ errorMessage }}
          </p>
          <p v-if="result && !working" class="mt-3 text-sm" role="status">
            {{
              hasNewEntries(result)
                ? t`Import complete. ${result.vouchers.created} vouchers imported.`
                : t`Nothing new to import.`
            }}
          </p>
        </section>

        <section v-if="report" class="py-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 class="font-semibold">
              {{ isBusy ? t`4. Reconciliation` : t`5. Reconciliation` }}
            </h2>
            <div class="flex flex-wrap items-center gap-4">
              <label class="flex items-center gap-2 text-sm">
                <input v-model="onlyDifferences" type="checkbox" />
                {{ t`Only differences` }}
              </label>
              <Button :disabled="busy" @click="exportReport">
                {{ t`Export CSV` }}
              </Button>
            </div>
          </div>
          <p class="mt-2 text-sm text-gray-600 dark:text-gray-400">
            {{ t`Balances as of ${toDate}. Amounts are credit minus debit.` }}
          </p>
          <p
            v-if="report.missing.length"
            class="mt-2 text-sm text-red-600 dark:text-red-400"
          >
            {{ t`${report.missing.length} vouchers are missing from Ledra.` }}
          </p>
          <div
            class="mt-3 overflow-x-auto rounded-md border dark:border-gray-800"
          >
            <table class="w-full whitespace-nowrap text-sm">
              <thead class="bg-gray-100 dark:bg-gray-900">
                <tr>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`Ledger` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-end">
                    {{ isBusy ? t`Busy` : t`Tally` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-end">{{ t`Ledra` }}</th>
                  <th scope="col" class="px-3 py-2 text-end">
                    {{ t`Difference` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-start">{{ t`OK` }}</th>
                </tr>
              </thead>
              <tbody class="divide-y dark:divide-gray-800">
                <tr v-for="row in visibleRows" :key="row.tallyName">
                  <th scope="row" class="px-3 py-2 text-start font-medium">
                    {{ row.tallyName }}
                    <span
                      v-if="row.account !== row.tallyName"
                      class="
                        block
                        text-xs
                        font-normal
                        text-gray-600
                        dark:text-gray-400
                      "
                    >
                      {{ row.account }}
                    </span>
                  </th>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(row.tally) }}
                  </td>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(row.ledra) }}
                  </td>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(row.difference) }}
                  </td>
                  <td
                    class="px-3 py-2"
                    :class="{ 'text-red-600 dark:text-red-400': !row.ok }"
                  >
                    {{ row.ok ? t`Yes` : t`No` }}
                    <span
                      v-if="
                        row.closingDifference &&
                        !fyo.pesa(row.closingDifference).isZero()
                      "
                      class="block text-xs tabular-nums"
                    >
                      {{
                        t`Closing difference ${money(row.closingDifference)}`
                      }}
                    </span>
                  </td>
                </tr>
                <tr v-if="!visibleRows.length">
                  <td
                    colspan="5"
                    class="px-3 py-3 text-gray-600 dark:text-gray-400"
                  >
                    {{
                      onlyDifferences
                        ? t`No ledger differences.`
                        : t`No ledgers to reconcile.`
                    }}
                  </td>
                </tr>
              </tbody>
              <tfoot
                class="
                  border-t
                  bg-gray-100
                  dark:border-gray-800 dark:bg-gray-900
                  font-semibold
                  tabular-nums
                "
              >
                <tr>
                  <th scope="row" class="px-3 py-2 text-start">
                    {{ t`Total (all ledgers)` }}
                  </th>
                  <td class="px-3 py-2 text-end">
                    {{ money(report.totals.tally) }}
                  </td>
                  <td class="px-3 py-2 text-end">
                    {{ money(report.totals.ledra) }}
                  </td>
                  <td class="px-3 py-2 text-end">
                    {{ money(report.totals.difference) }}
                  </td>
                  <td class="px-3 py-2">{{ report.ok ? t`Yes` : t`No` }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import { DatabaseDemux } from 'fyo/demux/db';
import { DateTime } from 'luxon';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { saveTallyReconciliationCSV } from 'src/utils/tallyReconciliationCsv';
import { computed, ref, shallowRef } from 'vue';
import type { PropType } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { parseTallyMasters } from '../../importers/tally/masters';
import type { runTallyImport } from '../../importers/tally/runTallyImport';
import { parseTallyVouchers } from '../../importers/tally/vouchers';
import { decodeTallyBuffer, parseXml } from '../../importers/tally/xml';
import { convertBusy } from '../../importers/busy/convert';
import type { XmlNode } from '../../importers/tally/xml';

type ImportResult = Awaited<ReturnType<typeof runTallyImport>>;
type SelectedFile<T> = { name: string; data: T };

const props = defineProps({
  source: { type: String as PropType<'tally' | 'busy'>, default: 'tally' },
});
const isBusy = computed(() => props.source === 'busy');

const mastersFile =
  shallowRef<SelectedFile<ReturnType<typeof parseTallyMasters>>>();
const vouchersFile = shallowRef<SelectedFile<XmlNode>>();
const preview = shallowRef<ImportResult>();
const result = shallowRef<ImportResult>();
const toDate = ref('');
const working = ref('');
const busy = ref(false);
const errorMessage = ref('');
const onlyDifferences = ref(false);
const db = new DatabaseDemux(fyo.isElectron);

const masters = computed(() => {
  const data = mastersFile.value?.data;
  if (!data || !vouchersFile.value) return data;

  // Some Day Book exports also include definitions for their posting ledgers.
  const supplemental = parseTallyMasters(vouchersFile.value.data);
  const names = new Set(data.ledgers.map(({ name }) => name));
  return {
    ...data,
    ledgers: data.ledgers.concat(
      supplemental.ledgers.filter(({ name }) => !names.has(name))
    ),
  };
});

const vouchers = shallowRef<ReturnType<typeof parseTallyVouchers>>([]);
const masterCounts = computed(() => {
  const counts = preview.value?.masters.counts;
  return [
    [t`Ledgers`, masters.value?.ledgers.length ?? 0],
    [
      t`Parties`,
      counts ? counts.Party.created + counts.Party.skippedExisting : 0,
    ],
    [t`Items`, masters.value?.stockItems.length ?? 0],
    [t`Vouchers`, vouchers.value.length],
  ] as const;
});
const voucherTypes = computed(() => {
  const counts = new Map<string, number>();
  for (const { type } of vouchers.value) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b));
});
const fallbacks = computed(
  () => preview.value?.vouchers.documents.filter(({ reason }) => reason) ?? []
);
const report = computed(() => result.value?.reconciliation);
const visibleRows = computed(
  () =>
    report.value?.rows.filter(({ ok }) => !onlyDifferences.value || !ok) ?? []
);

onBeforeRouteLeave(() => !busy.value);

// Reconciliation amounts arrive as exact pesa strings with full precision.
function money(value: string) {
  return fyo.format(fyo.pesa(value), 'Currency');
}

function resetResults() {
  preview.value = undefined;
  result.value = undefined;
  onlyDifferences.value = false;
  errorMessage.value = '';
}

function updateVouchers() {
  vouchers.value = vouchersFile.value
    ? parseTallyVouchers(
        vouchersFile.value.data,
        mastersFile.value?.data.voucherTypes
      )
    : [];
  const latest = vouchers.value.reduce(
    (date, voucher) => (voucher.date > date ? voucher.date : date),
    ''
  );
  toDate.value = latest || DateTime.local().toISODate();
}

function removeVouchers() {
  vouchersFile.value = undefined;
  resetResults();
  updateVouchers();
}

function setReconciliationDate(event: Event) {
  toDate.value = (event.target as HTMLInputElement).value;
  resetResults();
}

function showError(error: unknown) {
  errorMessage.value = error instanceof Error ? error.message : String(error);
}

async function pickFile(kind: 'masters' | 'vouchers') {
  busy.value = true;
  errorMessage.value = '';
  try {
    const { canceled, success, name, data } = await ipc.selectFile({
      title:
        kind === 'masters' ? t`Select masters XML` : t`Select vouchers XML`,
      filters: [{ name: 'XML', extensions: ['xml'] }],
    });
    if (canceled) return;

    resetResults();
    if (!success) throw new Error(t`Could not read the selected XML file.`);
    const root = parseXml(decodeTallyBuffer(data));
    if (kind === 'masters') {
      const data = parseTallyMasters(root);
      if (!data.ledgers.length) {
        throw new Error(t`The masters file contains no Tally ledgers.`);
      }
      mastersFile.value = { name, data };
    } else {
      vouchersFile.value = { name, data: root };
    }
    updateVouchers();
  } catch (error) {
    resetResults();
    if (kind === 'masters') mastersFile.value = undefined;
    else vouchersFile.value = undefined;
    vouchers.value = [];
    if (mastersFile.value) updateVouchers();
    showError(error);
  } finally {
    busy.value = false;
  }
}

async function pickBusy() {
  busy.value = true;
  errorMessage.value = '';
  try {
    const selection = await ipc.selectBusyData();
    if (selection.canceled) return;
    resetResults();
    if (selection.error || !selection.data) {
      throw new Error(selection.error ?? t`Could not read the Busy data.`);
    }
    const converted = convertBusy(selection.data);
    const years = selection.data.years.length;
    mastersFile.value = {
      name: [
        selection.data.companyName,
        years === 1 ? t`1 financial year` : t`${years} financial years`,
      ]
        .filter(Boolean)
        .join(' · '),
      data: converted.masters,
    };
    vouchers.value = converted.vouchers;
    toDate.value = converted.toDate;
  } catch (error) {
    resetResults();
    mastersFile.value = undefined;
    vouchers.value = [];
    showError(error);
  } finally {
    busy.value = false;
  }
}

function hasNewEntries(importResult: ImportResult) {
  return (
    importResult.vouchers.created > 0 ||
    Object.values(importResult.masters.counts).some(
      ({ created }) => created > 0
    )
  );
}

async function run(isPreview: boolean) {
  if (!masters.value || !toDate.value || busy.value) return;
  busy.value = true;
  errorMessage.value = '';
  result.value = undefined;
  onlyDifferences.value = false;
  working.value = isPreview
    ? t`Preparing import preview…`
    : isBusy.value
    ? t`Importing and reconciling Busy data…`
    : t`Importing and reconciling Tally data…`;
  try {
    const options: Parameters<typeof runTallyImport>[3] = {
      preview: isPreview,
      user: fyo.auth.user,
      toDate: toDate.value,
    };
    const response = (await db.callBespoke(
      'runTallyImport',
      fyo.db.dbPath,
      masters.value,
      vouchers.value,
      options
    )) as ImportResult;
    if (isPreview) {
      preview.value = response;
    } else {
      preview.value = undefined;
      result.value = response;
      if (hasNewEntries(response)) {
        // The import uses its own Fyo instance. Drop persisted documents that
        // can have changed, including invoices settled by imported payments.
        const schemas = [
          ...Object.keys(response.masters.counts),
          'SalesInvoice',
          'PurchaseInvoice',
          'Payment',
          'NumberSeries',
        ];
        for (const schema of schemas) {
          for (const [name, doc] of Object.entries(
            fyo.docs.get(schema) ?? {}
          )) {
            if (doc?.inserted) fyo.doc.removeFromCache(schema, name);
          }
        }
      }
    }
  } catch (error) {
    if (isPreview) preview.value = undefined;
    showError(error);
  } finally {
    working.value = '';
    busy.value = false;
  }
}

async function exportReport() {
  if (!report.value || busy.value) return;
  busy.value = true;
  errorMessage.value = '';
  try {
    await saveTallyReconciliationCSV(
      report.value,
      isBusy.value ? 'Busy Reconciliation' : undefined,
      isBusy.value ? 'Busy' : undefined
    );
  } catch (error) {
    showError(error);
  } finally {
    busy.value = false;
  }
}
</script>
