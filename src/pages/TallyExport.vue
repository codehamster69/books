<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Export to Tally`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <p class="text-sm text-gray-700 dark:text-gray-300">
            {{
              t`Make Tally XML files of your books for your CA: ledgers with opening balances, customers and suppliers with GSTIN and bill-wise details, and every voucher in the period.`
            }}
          </p>
          <div class="mt-4 flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`From Date` }}
              <input v-model="fromDate" type="date" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`To Date` }}
              <input v-model="toDate" type="date" :class="inputClass" />
            </label>
            <Button
              :disabled="loading || !fromDate || !toDate"
              @click="prepare"
            >
              {{ loading ? t`Preparing...` : t`Prepare Files` }}
            </Button>
          </div>
          <p v-if="errorMessage" class="mt-3 text-sm text-red-600">
            {{ errorMessage }}
          </p>
        </section>

        <section v-if="data" class="py-5 text-sm">
          <p>
            {{
              t`${data.ledgers.length} ledgers, ${
                data.groups.length
              } groups and ${data.vouchers.length} vouchers from ${formatDate(
                data.booksFrom
              )} to ${formatDate(data.booksTo)}.`
            }}
          </p>
          <ul v-if="data.warnings.length" class="mt-2 text-red-600">
            <li v-for="(warning, i) in data.warnings" :key="i">
              {{ warning }}
            </li>
          </ul>
          <div class="mt-3 flex flex-wrap gap-3">
            <Button @click="save('masters')">
              {{ t`1. Save Masters File` }}
            </Button>
            <Button @click="save('vouchers')">
              {{ t`2. Save Transactions File` }}
            </Button>
          </div>
          <ol
            class="
              mt-4
              list-decimal
              ps-5
              space-y-1
              text-gray-700
              dark:text-gray-300
            "
          >
            <li>
              {{
                t`In TallyPrime, open a company whose books begin on ${formatDate(
                  data.booksFrom
                )}.`
              }}
            </li>
            <li>
              {{
                t`Import > Masters, pick the masters file. If Tally asks what to do with masters that already exist (such as Cash), choose to modify them with the new data.`
              }}
            </li>
            <li>{{ t`Import > Transactions, pick the transactions file.` }}</li>
            <li>
              {{
                t`Check the Trial Balance in Tally against Ledra's for the same dates.`
              }}
            </li>
          </ol>
          <p class="mt-3 text-gray-600 dark:text-gray-400">
            {{
              t`Invoices go across as accounting vouchers: amounts, taxes and parties, without stock items.`
            }}
          </p>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import { DateTime } from 'luxon';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import { getSavePath } from 'src/utils/ui';
import { ref, shallowRef } from 'vue';
import type { TallyExportData } from '../../importers/tally/exportTally';
import {
  buildTallyMastersXml,
  buildTallyVouchersXml,
  getTallyExportData,
} from '../../importers/tally/exportTally';

const inputClass =
  'h-8 rounded-md border px-2 bg-transparent dark:border-gray-700 dark:text-gray-100 dark:bg-gray-900';

// Default to the financial year so far.
function getYearStart() {
  const start = fyo.singles.AccountingSettings?.fiscalYearStart as
    | Date
    | string
    | undefined;
  const today = DateTime.now();
  const startDate = start
    ? DateTime.fromJSDate(new Date(start))
    : DateTime.fromObject({ month: 4, day: 1 });
  let yearStart = startDate.set({ year: today.year });
  if (yearStart > today) {
    yearStart = yearStart.minus({ years: 1 });
  }
  return yearStart.toISODate()!;
}

const fromDate = ref(getYearStart());
const toDate = ref(DateTime.now().toISODate()!);
const loading = ref(false);
const errorMessage = ref('');
const data = shallowRef<TallyExportData | null>(null);

function formatDate(date: string) {
  return fyo.format(date, 'Date');
}

async function prepare() {
  loading.value = true;
  errorMessage.value = '';
  data.value = null;
  try {
    if (fromDate.value > toDate.value) {
      throw new Error(t`From Date must be on or before To Date.`);
    }
    data.value = await getTallyExportData(fyo, {
      fromDate: fromDate.value,
      toDate: toDate.value,
    });
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function save(kind: 'masters' | 'vouchers') {
  if (!data.value) {
    return;
  }
  const company = data.value.companyName || 'Ledra';
  const suffix = kind === 'masters' ? t`Tally Masters` : t`Tally Transactions`;
  const { canceled, filePath } = await getSavePath(
    `${company} ${suffix} ${data.value.booksFrom} to ${data.value.booksTo}`,
    'xml'
  );
  if (canceled || !filePath) {
    return;
  }
  const xml =
    kind === 'masters'
      ? buildTallyMastersXml(data.value)
      : buildTallyVouchersXml(data.value);
  await ipc.saveData(xml, filePath);
  showToast({ type: 'success', message: t`File saved`, duration: 'short' });
}
</script>
