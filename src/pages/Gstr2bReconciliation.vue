<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`GSTR-2B Reconciliation`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-6xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <div class="flex flex-wrap items-center gap-3">
            <Button :disabled="busy" @click="pickFile">
              {{ t`Choose GSTR-2B JSON` }}
            </Button>
            <span v-if="fileName" class="break-all text-sm">
              {{ fileName }}
            </span>
          </div>
          <p
            v-if="errorMessage"
            class="mt-3 text-sm text-red-600 dark:text-red-400"
            role="alert"
          >
            {{ errorMessage }}
          </p>
        </section>

        <section v-if="file" class="py-5">
          <p class="text-sm">
            {{ t`Period` }}:
            <span class="font-semibold">{{ period }}</span> &nbsp;·&nbsp;
            {{ t`GSTIN` }}:
            <span class="font-semibold">{{ file.gstin }}</span>
          </p>
          <div class="mt-3 flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`From date` }}
              <input v-model="fromDate" type="date" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`To date` }}
              <input v-model="toDate" type="date" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Tolerance (rupees)` }}
              <input v-model="tolerance" type="text" :class="inputClass" />
            </label>
            <Button
              type="primary"
              :disabled="busy || !fromDate || !toDate"
              @click="reconcile"
            >
              {{ t`Reconcile` }}
            </Button>
          </div>
        </section>

        <section v-if="rows" class="py-5">
          <div class="flex flex-wrap gap-3">
            <button
              class="btn border text-start text-sm px-3 py-2"
              :class="blockClass(null)"
              @click="filter = null"
            >
              <div class="font-semibold">{{ t`All` }}</div>
              <div>{{ rows.length }}</div>
            </button>
            <button
              v-for="s in summary"
              :key="s.status"
              class="btn border text-start text-sm px-3 py-2"
              :class="blockClass(s.status)"
              @click="filter = s.status"
            >
              <div class="font-semibold">{{ statusLabel(s.status) }}</div>
              <div>{{ s.count }}</div>
              <div class="text-xs text-gray-600 dark:text-gray-400">
                {{ t`GSTR-2B` }}: {{ money(s.portalTax) }}
              </div>
              <div class="text-xs text-gray-600 dark:text-gray-400">
                {{ t`Books` }}: {{ money(s.bookTax) }}
              </div>
            </button>
          </div>
        </section>

        <section v-if="rows" class="py-5">
          <div class="flex justify-end">
            <Button :disabled="!visibleRows.length" @click="exportCsv">
              {{ t`Export CSV` }}
            </Button>
          </div>
          <div class="mt-3 overflow-x-auto rounded-md border border-line">
            <table class="w-full whitespace-nowrap text-sm">
              <thead class="border-b border-line">
                <tr>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`Status` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`Supplier` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`GSTR-2B No.` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`Books entry` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`Date` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-end">
                    {{ t`Taxable value` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-end">
                    {{ t`Tax (GSTR-2B)` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-end">
                    {{ t`Tax (books)` }}
                  </th>
                  <th scope="col" class="px-3 py-2 text-start">
                    {{ t`Notes` }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y dark:divide-gray-800">
                <tr v-for="(row, i) in visibleRows" :key="i">
                  <td class="px-3 py-2">{{ statusLabel(row.status) }}</td>
                  <td class="px-3 py-2">
                    {{ supplier(row) }}
                    <span
                      class="block text-xs text-gray-600 dark:text-gray-400"
                    >
                      {{ gstin(row) }}
                    </span>
                  </td>
                  <td class="px-3 py-2">{{ row.portal?.number }}</td>
                  <td class="px-3 py-2">
                    <a
                      v-if="row.book"
                      class="cursor-pointer underline"
                      @click="openBook(row.book)"
                    >
                      {{ row.book.name }}
                    </a>
                  </td>
                  <td class="px-3 py-2">{{ date(row) }}</td>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(taxable(row)) }}
                  </td>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(tax(row.portal)) }}
                  </td>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(tax(row.book)) }}
                  </td>
                  <td class="px-3 py-2">{{ notes(row) }}</td>
                </tr>
                <tr v-if="!visibleRows.length">
                  <td
                    colspan="9"
                    class="px-3 py-3 text-gray-600 dark:text-gray-400"
                  >
                    {{ t`No entries.` }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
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
import { getSavePath, routeTo } from 'src/utils/ui';
import { computed, ref, shallowRef } from 'vue';
import { generateCSV, guardFormulas } from 'utils/csvParser';
import {
  getBookBillsOfEntry,
  getBookPurchaseDocuments,
} from '../../regional/in/gstr2b/bookDocuments';
import {
  reconcileGstr2b,
  summarizeReconciliation,
} from '../../regional/in/gstr2b/matchGstr2b';
import type {
  BookPurchaseDocument,
  ReconciliationRow,
  ReconciliationStatus,
} from '../../regional/in/gstr2b/matchGstr2b';
import { parseGstr2b } from '../../regional/in/gstr2b/parseGstr2b';
import type {
  Gstr2bFile,
  Gstr2bTaxes,
} from '../../regional/in/gstr2b/parseGstr2b';

const inputClass = 'h-8 field-box px-3 bg-transparent dark:text-gray-100';

const file = shallowRef<Gstr2bFile>();
const fileName = ref('');
const fromDate = ref('');
const toDate = ref('');
const tolerance = ref('1');
const rows = shallowRef<ReconciliationRow[]>();
const filter = ref<ReconciliationStatus | null>(null);
const errorMessage = ref('');
const busy = ref(false);

const period = computed(() =>
  file.value
    ? `${file.value.period.slice(0, 2)}/${file.value.period.slice(2)}`
    : ''
);
const summary = computed(() =>
  rows.value ? summarizeReconciliation(rows.value) : []
);
const visibleRows = computed(() =>
  (rows.value ?? []).filter((r) => !filter.value || r.status === filter.value)
);

function money(value: string) {
  return fyo.format(fyo.pesa(value), 'Currency');
}

function statusLabel(status: ReconciliationStatus) {
  const labels: Record<ReconciliationStatus, string> = {
    Matched: t`Matched`,
    Mismatch: t`Mismatch`,
    Probable: t`Probable`,
    'Missing in books': t`Missing in books`,
    'Missing in GSTR-2B': t`Missing in GSTR-2B`,
  };
  return labels[status];
}

function blockClass(status: ReconciliationStatus | null) {
  return filter.value === status ? 'btn-primary is-active' : 'border-line';
}

function tax(doc?: Gstr2bTaxes) {
  if (!doc) return '0';
  return [doc.igst, doc.cgst, doc.sgst, doc.cess].reduce(
    (sum, v) => sum.add(fyo.pesa(v).abs()),
    fyo.pesa(0)
  ).store;
}

const supplier = (r: ReconciliationRow) =>
  r.portal?.tradeName || r.book?.party || '';
const gstin = (r: ReconciliationRow) => r.portal?.gstin || r.book?.gstin || '';
const date = (r: ReconciliationRow) => r.portal?.date || r.book?.date || '';
const taxable = (r: ReconciliationRow) =>
  fyo.pesa((r.portal ?? r.book)?.taxable ?? '0').abs().store;

function notes(r: ReconciliationRow) {
  const parts = [...r.differences];
  if (r.portal && !r.portal.itcAvailable) {
    parts.push(t`ITC not available (${r.portal.itcReason})`);
  }
  return parts.join('; ');
}

async function openBook({ docType, name }: BookPurchaseDocument) {
  const schemaName =
    docType === 'Bill of Entry' ? 'BillOfEntry' : 'PurchaseInvoice';
  await routeTo(`/edit/${schemaName}/${name}`);
}

async function pickFile() {
  busy.value = true;
  errorMessage.value = '';
  try {
    const { canceled, success, name, data } = await ipc.selectFile({
      title: t`Select GSTR-2B JSON`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled) return;
    if (!success) throw new Error(t`Could not read the selected file.`);

    const parsed = parseGstr2b(JSON.parse(new TextDecoder().decode(data)));
    file.value = parsed;
    fileName.value = name;
    rows.value = undefined;
    filter.value = null;

    const month = DateTime.fromFormat(parsed.period, 'MMyyyy');
    fromDate.value = month.startOf('month').toISODate() ?? '';
    toDate.value = month.endOf('month').toISODate() ?? '';
  } catch (err) {
    file.value = undefined;
    fileName.value = '';
    rows.value = undefined;
    errorMessage.value = err instanceof Error ? err.message : String(err);
    return;
  } finally {
    busy.value = false;
  }
  await reconcile();
}

async function reconcile() {
  if (!file.value) return;
  busy.value = true;
  errorMessage.value = '';
  try {
    const books = [
      ...(await getBookPurchaseDocuments(fyo, fromDate.value, toDate.value)),
      ...(await getBookBillsOfEntry(fyo, fromDate.value, toDate.value)),
    ];
    rows.value = reconcileGstr2b(file.value.documents, books, {
      tolerance: tolerance.value || '1',
    });
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function exportCsv() {
  const header = [
    t`Status`,
    t`Supplier`,
    t`GSTIN`,
    t`GSTR-2B No.`,
    t`Books entry`,
    t`Date`,
    t`Taxable value`,
    t`Tax (GSTR-2B)`,
    t`Tax (books)`,
    t`Notes`,
  ];
  const body = visibleRows.value.map((r) => [
    statusLabel(r.status),
    supplier(r),
    gstin(r),
    r.portal?.number ?? '',
    r.book?.name ?? '',
    date(r),
    taxable(r),
    tax(r.portal),
    tax(r.book),
    notes(r),
  ]);
  const { canceled, filePath } = await getSavePath(
    'GSTR-2B Reconciliation',
    'csv'
  );
  if (canceled || !filePath) return;
  await ipc.saveData(generateCSV(guardFormulas([header, ...body])), filePath);
}
</script>
