<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Scan Bill`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div
        class="max-w-4xl mx-auto px-6 pb-10 text-gray-900 dark:text-gray-100"
      >
        <p class="py-4 text-sm text-gray-600 dark:text-gray-400">
          {{
            t`Choose a photo or PDF of a supplier's bill. Ledra reads the e-invoice QR code, or the printed text, on this computer and fills a draft purchase invoice for you to check. Nothing is uploaded.`
          }}
        </p>

        <section
          class="
            py-4
            border-t
            dark:border-gray-800
            flex flex-wrap
            items-center
            gap-3
          "
          @dragover.prevent
          @drop.prevent="onDrop"
        >
          <button
            class="assist-btn"
            :disabled="busy"
            @click="fileInput?.click()"
          >
            {{ fileName ? t`Choose another bill` : t`Choose bill` }}
          </button>
          <span v-if="fileName" class="text-sm break-all">{{ fileName }}</span>
          <span v-else class="text-sm text-gray-500">{{
            t`or drop it here`
          }}</span>
          <input
            ref="fileInput"
            type="file"
            class="hidden"
            accept="image/*,application/pdf"
            @change="onPick"
          />
        </section>

        <p v-if="status" class="text-sm py-2" role="status">{{ status }}</p>
        <p v-if="error" class="text-sm py-2 text-red-600" role="alert">
          {{ error }}
        </p>

        <section v-if="bill" class="py-4 border-t dark:border-gray-800">
          <h2 class="font-semibold">
            {{ t`Check the details` }}
            <span class="ms-2 text-xs font-normal text-gray-500">{{
              sourceLabel
            }}</span>
          </h2>

          <ul
            v-if="bill.warnings.length"
            class="mt-3 border-s-2 border-yellow-500 ps-3 text-sm space-y-1"
          >
            <li v-for="w in bill.warnings" :key="w">{{ w }}</li>
          </ul>

          <div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <label class="flex flex-col gap-1">
              {{ t`Supplier` }}
              <input
                v-model="partyName"
                class="assist-input"
                list="assist-parties"
                :disabled="!!matchedParty"
              />
              <span v-if="matchedParty" class="text-xs text-gray-500">
                {{ t`Found by GSTIN ${bill.sellerGstin}` }}
              </span>
              <span
                v-else-if="partyName && !partyExists"
                class="text-xs text-gray-500"
              >
                {{ t`A new supplier will be created`
                }}{{
                  bill.sellerGstin
                    ? ' ' + t`with GSTIN ${bill.sellerGstin}`
                    : ''
                }}
              </span>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Supplier GSTIN` }}
              <input
                v-model="bill.sellerGstin"
                class="assist-input"
                :disabled="!!matchedParty"
                @change="matchParty"
              />
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Supplier invoice no` }}
              <input v-model="bill.invoiceNo" class="assist-input" />
              <span v-if="duplicateOf" class="text-xs text-red-600">
                {{ t`Already entered as ${duplicateOf}` }}
              </span>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Invoice date` }}
              <input v-model="bill.date" type="date" class="assist-input" />
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Item` }}
              <input
                v-model="itemName"
                class="assist-input"
                list="assist-items"
                :placeholder="t`Pick or type a new item`"
              />
              <span
                v-if="itemName && !itemExists"
                class="text-xs text-gray-500"
              >
                {{ t`A new item will be created` }}
              </span>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`GST rate` }}
              <select v-model.number="taxRate" class="assist-input">
                <option :value="null" disabled>{{ t`Choose` }}</option>
                <option v-for="r in GST_SLABS" :key="r" :value="r">
                  {{ r }}%
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Taxable value` }}
              <input
                v-model.number="bill.taxableValue"
                type="number"
                step="0.01"
                class="assist-input"
              />
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Bill total` }}
              <input
                v-model.number="bill.total"
                type="number"
                step="0.01"
                class="assist-input"
              />
            </label>
            <label class="flex items-center gap-2">
              <input v-model="bill.interState" type="checkbox" />
              {{ t`Supplier is in another state (IGST)` }}
            </label>
          </div>

          <div class="mt-6 flex flex-wrap gap-3">
            <button
              class="assist-btn"
              :disabled="!canCreate || busy"
              @click="create"
            >
              {{ t`Create draft purchase invoice` }}
            </button>
            <button class="assist-btn" @click="showText = !showText">
              {{ showText ? t`Hide read text` : t`Show read text` }}
            </button>
          </div>
          <pre
            v-if="showText"
            class="
              mt-3
              border
              rounded-md
              p-3
              text-xs
              whitespace-pre-wrap
              dark:border-gray-800
            "
            >{{ rawText || t`(no text)` }}</pre
          >
        </section>

        <datalist id="assist-parties">
          <option v-for="p in suppliers" :key="p" :value="p" />
        </datalist>
        <datalist id="assist-items">
          <option v-for="i in itemNames" :key="i" :value="i" />
        </datalist>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import { DateTime } from 'luxon';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import { getFormRoute, routeTo } from 'src/utils/ui';
import { computed, onMounted, ref, shallowRef } from 'vue';
import { parseBillQr, type EInvoiceQrData } from '../../../assist/billScan/einvoiceQr';
import { extractBillFields } from '../../../assist/billScan/extractFields';
import { nameSimilarity } from '../../../assist/common/fuzzy';
import {
  billToInvoiceInput,
  GST_SLABS,
  mergeBillSources,
  type ScannedBill,
} from '../../../assist/billScan/scannedBill';
import {
  createInvoiceDraft,
  createItem,
  createParty,
  findPartyByGstin,
  loadVoiceContext,
} from '../../../assist/draft/createDraft';

const fileInput = ref<HTMLInputElement>();
const fileName = ref('');
const busy = ref(false);
const status = ref('');
const error = ref('');
const bill = ref<ScannedBill | null>(null);
const rawText = ref('');
const showText = ref(false);
const partyName = ref('');
const matchedParty = ref<string | null>(null);
const itemName = ref('');
const taxRate = ref<number | null>(null);
const duplicateOf = ref('');
const parties = shallowRef<readonly { name: string; role?: string }[]>([]);
const itemNames = shallowRef<string[]>([]);

const suppliers = computed(() =>
  parties.value.filter((p) => p.role !== 'Customer').map((p) => p.name)
);
const partyExists = computed(() => parties.value.some((p) => p.name === partyName.value));
const itemExists = computed(() => itemNames.value.includes(itemName.value));
const canCreate = computed(
  () =>
    !!bill.value &&
    !!partyName.value.trim() &&
    !!itemName.value.trim() &&
    taxRate.value !== null &&
    !!bill.value.date &&
    (bill.value.taxableValue || bill.value.total)
);
const sourceLabel = computed(() => {
  switch (bill.value?.source) {
    case 'qr':
      return t`Read from the e-invoice QR code`;
    case 'qr+text':
      return t`Read from the e-invoice QR code and the printed text`;
    default:
      return t`Read from the printed text. Check every field.`;
  }
});

onMounted(loadMasters);

async function loadMasters() {
  const context = await loadVoiceContext(fyo, DateTime.local().toISODate()!);
  parties.value = context.parties;
  itemNames.value = context.items.map((i) => i.name);
}

function onPick(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (file) {
    void scan(file);
  }
  (event.target as HTMLInputElement).value = '';
}

function onDrop(event: DragEvent) {
  const file = event.dataTransfer?.files[0];
  if (file && !busy.value) {
    void scan(file);
  }
}

async function scan(file: File) {
  busy.value = true;
  error.value = '';
  bill.value = null;
  fileName.value = file.name;
  try {
    const canvases: HTMLCanvasElement[] = [];
    let text = '';
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      status.value = t`Opening PDF…`;
      const { readPdf } = await import('src/utils/assist/pdf');
      for (const page of await readPdf(file)) {
        canvases.push(page.canvas);
        text += `${page.text}\n`;
      }
    } else {
      const { imageFileToCanvas } = await import('src/utils/assist/qr');
      canvases.push(await imageFileToCanvas(file));
    }

    status.value = t`Looking for the e-invoice QR code…`;
    const { findQrText } = await import('src/utils/assist/qr');
    let qr: EInvoiceQrData | null = null;
    for (const canvas of canvases) {
      const found = findQrText(canvas);
      const parsed = found ? parseBillQr(found) : null;
      if (parsed?.kind === 'einvoice') {
        qr = parsed;
        break;
      }
    }

    // Scanned PDFs and photos have no text layer: read them with OCR.
    if (text.replace(/\s/g, '').length < 40) {
      status.value = t`Reading the printed text… this can take a few seconds`;
      const { recognizeText } = await import('src/utils/assist/ocr');
      text = '';
      for (const canvas of canvases.slice(0, 1)) {
        text += `${await recognizeText(canvas)}\n`;
      }
    }
    rawText.value = text;

    const ownGstin = (fyo.singles.AccountingSettings?.gstin as string | undefined) ?? '';
    const extracted = text.trim() ? extractBillFields(text, ownGstin) : null;
    if (!qr && !extracted) {
      throw new Error(t`Nothing could be read from this file.`);
    }
    bill.value = mergeBillSources(qr, extracted);
    taxRate.value = bill.value.taxRate;
    partyName.value = bill.value.sellerName;
    itemName.value = '';
    await matchParty();
    status.value = '';
  } catch (e) {
    status.value = '';
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function matchParty() {
  if (!bill.value) {
    return;
  }
  matchedParty.value = bill.value.sellerGstin
    ? await findPartyByGstin(fyo, bill.value.sellerGstin)
    : null;
  // No GSTIN read: match the printed name ("JUST EPAULETTES") to an
  // existing supplier rather than creating a duplicate.
  if (!matchedParty.value && partyName.value) {
    let best: { name: string; score: number } | null = null;
    for (const party of parties.value) {
      if (party.role === 'Customer') {
        continue;
      }
      const score = nameSimilarity(partyName.value, party.name);
      if (score >= 0.92 && (!best || score > best.score)) {
        best = { name: party.name, score };
      }
    }
    matchedParty.value = best?.name ?? null;
  }
  if (matchedParty.value) {
    partyName.value = matchedParty.value;
  }
  await checkDuplicate();
}

async function checkDuplicate() {
  duplicateOf.value = '';
  const hasBillNo = fyo.schemaMap.PurchaseInvoice?.fields.some((f) => f.fieldname === 'billNo');
  if (!hasBillNo || !bill.value?.invoiceNo || !matchedParty.value) {
    return;
  }
  const rows = (await fyo.db.getAllRaw('PurchaseInvoice', {
    fields: ['name'],
    filters: { party: matchedParty.value, billNo: bill.value.invoiceNo, cancelled: false },
    limit: 1,
  })) as { name: string }[];
  duplicateOf.value = rows[0]?.name ?? '';
}

async function create() {
  if (!bill.value || taxRate.value === null) {
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    let party = matchedParty.value ?? partyName.value.trim();
    if (!partyExists.value && !matchedParty.value) {
      party = await createParty(fyo, {
        name: party,
        gstin: bill.value.sellerGstin,
        role: 'Supplier',
      });
    }
    let item = itemName.value.trim();
    if (!itemExists.value) {
      item = await createItem(fyo, {
        name: item,
        hsnCode: bill.value.hsnCode,
        for: 'Purchases',
      });
    }
    const { doc, warnings } = await createInvoiceDraft(
      fyo,
      billToInvoiceInput(bill.value, { party, item, taxRate: taxRate.value })
    );
    const grandTotal = (doc.grandTotal as { float: number } | undefined)?.float;
    if (bill.value.total && grandTotal !== undefined && Math.abs(grandTotal - bill.value.total) > 1) {
      warnings.push(t`The draft total ${grandTotal} differs from the bill total ${bill.value.total}. Check the lines before submitting.`);
    }
    for (const message of warnings) {
      showToast({ type: 'warning', message });
    }
    await routeTo(getFormRoute(doc.schemaName, doc.name!));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<style src="./assist.css"></style>
