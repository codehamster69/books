<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`E-invoice and E-way Bill`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <div class="flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`From` }}
              <input v-model="fromDate" type="date" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`To` }}
              <input v-model="toDate" type="date" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Documents` }}
              <select v-model="source" :class="inputClass" @change="clear">
                <option value="sales">{{ t`Sales` }}</option>
                <option value="reverseCharge">
                  {{ t`Reverse charge purchases` }}
                </option>
              </select>
            </label>
            <label
              v-if="source === 'sales'"
              class="flex items-center gap-2 text-sm h-8"
            >
              <input v-model="includeUnregistered" type="checkbox" />
              {{ t`Include unregistered buyers (e-way bills only)` }}
            </label>
            <Button :disabled="loading || !fromDate || !toDate" @click="load">
              {{ t`Load` }}
            </Button>
          </div>
          <p
            v-if="source === 'reverseCharge'"
            class="mt-3 text-sm text-gray-600 dark:text-gray-400"
          >
            {{
              t`Purchases marked Reverse Charge from suppliers without a GSTIN. You issue the invoice for these, and from 1 January 2027 it needs an IRN if e-invoicing applies to you.`
            }}
          </p>
          <p v-if="errorMessage" class="mt-3 text-sm text-red-600">
            {{ errorMessage }}
          </p>

          <table v-if="docs.length" class="mt-4 w-full text-sm">
            <thead>
              <tr class="text-start border-b dark:border-gray-800">
                <th class="py-1 w-8"></th>
                <th class="py-1 text-start">{{ t`Number` }}</th>
                <th class="py-1 text-start">{{ t`Date` }}</th>
                <th class="py-1 text-start">{{ t`Type` }}</th>
                <th class="py-1 text-start">
                  {{ source === 'sales' ? t`Buyer` : t`Supplier` }}
                </th>
                <th class="py-1 text-start">{{ t`GSTIN` }}</th>
                <th class="py-1 text-end">{{ t`Total` }}</th>
                <th class="py-1 text-start ps-3">{{ t`IRN / E-way bill` }}</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="doc in docs" :key="doc.name">
                <tr>
                  <td class="py-1">
                    <input
                      v-model="selected[doc.name]"
                      type="checkbox"
                      :disabled="doc.problems.length > 0"
                    />
                  </td>
                  <td class="py-1">{{ doc.name }}</td>
                  <td class="py-1">{{ doc.date }}</td>
                  <td class="py-1">{{ doc.docType }}</td>
                  <td class="py-1">{{ otherParty(doc).legalName }}</td>
                  <td class="py-1">{{ otherParty(doc).gstin }}</td>
                  <td class="py-1 text-end tabular-nums">
                    {{ fyo.format(doc.total, 'Currency') }}
                  </td>
                  <td class="py-1 ps-3 text-xs">
                    <template v-if="records[doc.name]?.irn">
                      <span
                        v-if="records[doc.name]?.irnStatus === 'CNL'"
                        class="text-red-600"
                        >{{ t`IRN cancelled` }}</span
                      >
                      <span v-else class="text-green-600">{{
                        t`IRN ${records[doc.name]?.ackNo ?? ''}`
                      }}</span>
                      <span v-if="records[doc.name]?.ewbNo">
                        · {{ t`EWB ${records[doc.name]?.ewbNo ?? ''}` }}</span
                      >
                      <button
                        v-if="
                          apiReady && records[doc.name]?.irnStatus !== 'CNL'
                        "
                        class="ms-2 underline text-gray-600 dark:text-gray-400"
                        @click="cancelTarget = doc.name"
                      >
                        {{ t`Cancel IRN` }}
                      </button>
                    </template>
                  </td>
                </tr>
                <tr v-if="cancelTarget === doc.name">
                  <td></td>
                  <td colspan="7" class="pb-2">
                    <div class="flex flex-wrap items-end gap-2">
                      <select v-model="cancelReason" :class="inputClass">
                        <option
                          v-for="reason in IRN_CANCEL_REASONS"
                          :key="reason.value"
                          :value="reason.value"
                        >
                          {{ t`${reason.label}` }}
                        </option>
                      </select>
                      <input
                        v-model="cancelRemark"
                        type="text"
                        maxlength="100"
                        :placeholder="t`Remark`"
                        :class="inputClass"
                      />
                      <Button
                        type="primary"
                        :disabled="onlineBusy"
                        @click="cancelIrn(doc.name)"
                      >
                        {{ t`Cancel IRN on portal` }}
                      </Button>
                      <Button @click="cancelTarget = ''">{{ t`Back` }}</Button>
                    </div>
                    <p class="mt-1 text-gray-600 dark:text-gray-400">
                      {{
                        t`The portal allows this within 24 hours of the IRN. Cancel the invoice in Ledra too.`
                      }}
                    </p>
                  </td>
                </tr>
                <tr
                  v-if="doc.problems.length"
                  class="border-b dark:border-gray-800"
                >
                  <td></td>
                  <td colspan="7" class="pb-2">
                    <ul class="text-red-600">
                      <li v-for="problem in doc.problems" :key="problem">
                        {{ problem }}
                      </li>
                    </ul>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
          <p v-else-if="loaded" class="mt-4 text-sm">
            {{ t`No documents found.` }}
          </p>
        </section>

        <section class="py-5">
          <h2 class="font-semibold">{{ t`E-invoice` }}</h2>
          <div class="mt-2 flex flex-wrap gap-3">
            <Button :disabled="!einvoiceDocs.length" @click="exportEinvoice">
              {{ t`Export e-invoice JSON` }}
            </Button>
            <Button
              v-if="apiReady"
              type="primary"
              :disabled="!einvoiceDocs.length || onlineBusy"
              data-testid="irn-online"
              @click="generateIrnOnline"
            >
              {{ onlineBusy ? t`Working...` : t`Generate IRN online` }}
            </Button>
          </div>
          <p
            v-if="!apiReady && fyo.isElectron"
            class="mt-2 text-sm text-gray-600 dark:text-gray-400"
          >
            {{
              t`Have your own GSP or e-invoice API access? Add it in Settings > E-invoice API to get IRNs here in one click.`
            }}
          </p>
          <div v-if="onlineSummary" class="mt-2 text-sm">
            <p>
              {{ t`${onlineSummary.attached.length} done online.` }}
            </p>
            <ul v-if="onlineSummary.skipped.length" class="mt-1 text-red-600">
              <li
                v-for="item in onlineSummary.skipped"
                :key="item.docNo + item.reason"
              >
                {{ item.docNo }}: {{ item.reason }}
              </li>
            </ul>
          </div>
          <p class="mt-2 text-sm text-gray-600 dark:text-gray-400">
            {{
              t`Upload this file on the e-invoice portal (bulk upload) to get IRNs.`
            }}
          </p>
          <div class="mt-3">
            <Button :disabled="importing" @click="importResponse">
              {{ t`Import portal response` }}
            </Button>
          </div>
          <p class="mt-2 text-sm text-gray-600 dark:text-gray-400">
            {{
              t`Pick the response file the portal gives back (JSON or CSV) to attach the IRN, acknowledgement and QR code to each invoice for printing.`
            }}
          </p>
          <div v-if="importSummary" class="mt-2 text-sm">
            <p>
              {{ t`Attached to ${importSummary.attached.length} invoices.` }}
            </p>
            <ul v-if="importSummary.skipped.length" class="mt-1 text-red-600">
              <li
                v-for="item in importSummary.skipped"
                :key="item.docNo + item.reason"
              >
                {{ item.docNo }}: {{ item.reason }}
              </li>
            </ul>
          </div>
        </section>

        <section v-if="source === 'sales'" class="py-5">
          <h2 class="font-semibold">{{ t`E-way bill` }}</h2>
          <div class="mt-2 flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Transport mode` }}
              <select v-model.number="mode" :class="inputClass">
                <option :value="1">{{ t`Road` }}</option>
                <option :value="2">{{ t`Rail` }}</option>
                <option :value="3">{{ t`Air` }}</option>
                <option :value="4">{{ t`Ship` }}</option>
                <option :value="6">{{ t`Metro Rail` }}</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Distance (km)` }}
              <input
                v-model.number="distanceKm"
                type="number"
                min="0"
                :class="inputClass"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Vehicle number` }}
              <input v-model="vehicleNo" type="text" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Transporter ID` }}
              <input v-model="transporterId" type="text" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Transporter name` }}
              <input
                v-model="transporterName"
                type="text"
                :class="inputClass"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Transport document number` }}
              <input v-model="transportDocNo" type="text" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Transport document date` }}
              <input
                v-model="transportDocDate"
                type="date"
                :class="inputClass"
              />
            </label>
          </div>
          <ul v-if="problems.length" class="mt-3 text-sm text-red-600">
            <li v-for="problem in problems" :key="problem">{{ problem }}</li>
          </ul>
          <p
            v-if="selectedDocs.some((doc) => doc.export)"
            class="mt-3 text-sm text-gray-600 dark:text-gray-400"
          >
            {{
              t`Exports are left out. Make their e-way bills on the portal, with the port as the delivery address.`
            }}
          </p>
          <div class="mt-3 flex flex-wrap gap-3">
            <Button
              :disabled="problems.length > 0 || !ewayDocs.length"
              @click="exportEwayBill"
            >
              {{ t`Export e-way bill JSON` }}
            </Button>
            <Button
              v-if="apiReady"
              type="primary"
              :disabled="problems.length > 0 || !ewayDocs.length || onlineBusy"
              @click="generateEwbOnline"
            >
              {{ t`Generate e-way bill online (by IRN)` }}
            </Button>
          </div>
          <p
            v-if="apiReady"
            class="mt-2 text-sm text-gray-600 dark:text-gray-400"
          >
            {{
              t`Online e-way bills need the invoice's IRN first. For bills without an IRN (unregistered buyers), use the JSON file.`
            }}
          </p>
          <p class="mt-2 text-sm text-gray-600 dark:text-gray-400">
            {{
              t`Upload on the e-way bill portal under Generate > Bulk. Check the first upload on the portal before relying on this file.`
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
import { computed, onMounted, ref, shallowRef } from 'vue';
import type { EDocument } from '../../regional/in/edocs/eDocuments';
import {
  getEDocuments,
  getSelfInvoiceDocuments,
} from '../../regional/in/edocs/eDocuments';
import { buildEinvoiceFile } from '../../regional/in/edocs/einvoiceJson';
import type { IrpImportSummary } from '../../regional/in/edocs/irpResponse';
import {
  importIrpResults,
  parseIrpResponse,
} from '../../regional/in/edocs/irpResponse';
import {
  buildEwayBillFile,
  canMakeEwayBill,
  transportProblems,
} from '../../regional/in/edocs/ewaybillJson';
import type { Transport } from '../../regional/in/edocs/ewaybillJson';
import { getEInvoiceRecord } from '../../regional/in/edocs/irpResponse';
import {
  cancelIrnOnline,
  generateEwbsOnline,
  generateIrnsOnline,
  IRN_CANCEL_REASONS,
} from '../../regional/in/edocs/irpOnline';
import type { IrpCaller } from '../../regional/in/edocs/irpOnline';

const inputClass =
  'h-8 rounded-md border px-2 bg-transparent dark:border-gray-700 dark:text-gray-100';

const today = DateTime.local();
const fromDate = ref(today.startOf('month').toFormat('yyyy-MM-dd'));
const toDate = ref(today.toFormat('yyyy-MM-dd'));
const includeUnregistered = ref(false);
const source = ref<'sales' | 'reverseCharge'>('sales');
const loading = ref(false);
const loaded = ref(false);
const errorMessage = ref('');
const docs = shallowRef<EDocument[]>([]);
const selected = ref<Record<string, boolean>>({});

const mode = ref<Transport['mode']>(1);
const distanceKm = ref(0);
const vehicleNo = ref('');
const transporterId = ref('');
const transporterName = ref('');
const transportDocNo = ref('');
const transportDocDate = ref('');

const transport = computed<Transport>(() => ({
  mode: mode.value,
  distanceKm: distanceKm.value,
  vehicleNo: vehicleNo.value || undefined,
  transporterId: transporterId.value || undefined,
  transporterName: transporterName.value || undefined,
  transportDocNo: transportDocNo.value || undefined,
  transportDocDate: transportDocDate.value || undefined,
}));
const problems = computed(() => transportProblems(transport.value));

const selectedDocs = computed(() =>
  docs.value.filter((doc) => selected.value[doc.name] && !doc.problems.length)
);
const einvoiceDocs = computed(() =>
  selectedDocs.value.filter((doc) => !!doc.buyer.gstin || !!doc.export)
);
const ewayDocs = computed(() => selectedDocs.value.filter(canMakeEwayBill));

const otherParty = (doc: EDocument) =>
  source.value === 'sales' ? doc.buyer : doc.seller;

function clear() {
  docs.value = [];
  records.value = {};
  onlineSummary.value = null;
  cancelTarget.value = '';
  loaded.value = false;
}

async function load() {
  loading.value = true;
  errorMessage.value = '';
  try {
    docs.value =
      source.value === 'sales'
        ? await getEDocuments(fyo, fromDate.value, toDate.value, {
            includeUnregistered: includeUnregistered.value,
          })
        : await getSelfInvoiceDocuments(fyo, fromDate.value, toDate.value);
    selected.value = Object.fromEntries(
      docs.value.map((doc) => [doc.name, doc.problems.length === 0])
    );
    loaded.value = true;
    await loadRecords();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function save(data: string, filename: string) {
  const { canceled, filePath } = await getSavePath(filename, 'json');
  if (canceled || !filePath) return;
  await ipc.saveData(data, filePath);
  showToast({ type: 'success', message: t`File saved`, duration: 'short' });
}

async function exportEinvoice() {
  await save(
    buildEinvoiceFile(einvoiceDocs.value),
    `einvoice-${fromDate.value}-${toDate.value}`
  );
}

const importing = ref(false);
const importSummary = shallowRef<IrpImportSummary | null>(null);

async function importResponse() {
  importing.value = true;
  errorMessage.value = '';
  try {
    const { canceled, success, data } = await ipc.selectFile({
      title: t`Select e-invoice response file`,
      filters: [{ name: 'JSON or CSV', extensions: ['json', 'csv', 'txt'] }],
    });
    if (canceled) return;
    if (!success) throw new Error(t`Could not read the selected file.`);
    const results = parseIrpResponse(new TextDecoder().decode(data));
    if (!results.length) {
      throw new Error(t`The file has no e-invoice results.`);
    }
    importSummary.value = await importIrpResults(fyo, results);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    importing.value = false;
  }
}

async function exportEwayBill() {
  await save(
    buildEwayBillFile(ewayDocs.value, transport.value),
    `ewaybill-${fromDate.value}-${toDate.value}`
  );
}

// Live IRNs through the user's own API access, when set up.
const companyGstin = String(fyo.singles.AccountingSettings?.gstin ?? '')
  .trim()
  .toUpperCase();
const apiReady = ref(false);
const onlineBusy = ref(false);
const onlineSummary = shallowRef<IrpImportSummary | null>(null);
const records = ref<Record<string, Record<string, string> | null>>({});
const cancelTarget = ref('');
const cancelReason = ref('2');
const cancelRemark = ref('');

onMounted(async () => {
  if (!fyo.isElectron || !companyGstin) return;
  const settings = await ipc.getIrpSettings(companyGstin);
  apiReady.value = !!settings?.username && settings.hasPassword;
});

const call: IrpCaller = (request) => ipc.irpAction(companyGstin, request);

async function loadRecords() {
  const entries = await Promise.all(
    docs.value.map(
      async (doc) =>
        [
          doc.name,
          await getEInvoiceRecord(fyo, doc.name, doc.schemaName),
        ] as const
    )
  );
  records.value = Object.fromEntries(entries);
}

async function runOnline(work: () => Promise<IrpImportSummary>) {
  onlineBusy.value = true;
  errorMessage.value = '';
  try {
    onlineSummary.value = await work();
    await loadRecords();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    onlineBusy.value = false;
  }
}

async function generateIrnOnline() {
  await runOnline(() => generateIrnsOnline(fyo, einvoiceDocs.value, call));
}

async function generateEwbOnline() {
  await runOnline(() =>
    generateEwbsOnline(
      fyo,
      ewayDocs.value.map((doc) => doc.name),
      transport.value,
      call
    )
  );
}

async function cancelIrn(invoice: string) {
  onlineBusy.value = true;
  errorMessage.value = '';
  try {
    const result = await cancelIrnOnline(
      fyo,
      invoice,
      cancelReason.value,
      cancelRemark.value,
      call,
      source.value === 'sales' ? 'SalesInvoice' : 'PurchaseInvoice'
    );
    if (result.ok) {
      cancelTarget.value = '';
      cancelRemark.value = '';
      showToast({ type: 'success', message: t`IRN cancelled` });
      await loadRecords();
    } else {
      errorMessage.value = result.error;
    }
  } finally {
    onlineBusy.value = false;
  }
}
</script>
