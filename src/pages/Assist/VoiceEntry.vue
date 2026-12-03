<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Voice Entry`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div
        class="max-w-4xl mx-auto px-6 pb-10 text-gray-900 dark:text-gray-100"
      >
        <p class="py-4 text-sm text-gray-600 dark:text-gray-400">
          {{
            t`Say what to record, for example "Sales invoice to Sharma Traders, 10 bags cement at 350, 18% GST" or "Received 5000 from Shah Brothers in cash". Speech is recognised on this computer; the speech model downloads once on first use.`
          }}
        </p>

        <section
          class="
            py-4
            border-t
            dark:border-gray-800
            flex flex-wrap
            items-end
            gap-4
            text-sm
          "
        >
          <label class="flex flex-col gap-1">
            {{ t`Language` }}
            <select
              v-model="language"
              class="assist-input"
              :disabled="recording || working"
            >
              <option value="en">{{ t`English` }}</option>
              <option value="hi">{{ t`Hindi / Hinglish` }}</option>
            </select>
          </label>
          <label class="flex flex-col gap-1">
            {{ t`Speech model` }}
            <select
              v-model="model"
              class="assist-input"
              :disabled="recording || working"
            >
              <option v-for="m in SPEECH_MODELS" :key="m.id" :value="m.id">
                {{ m.label }}
              </option>
            </select>
          </label>
          <button
            class="assist-btn"
            :class="{ recording }"
            :disabled="working"
            :aria-pressed="recording"
            @click="toggleRecording"
          >
            {{ recording ? t`Stop and read` : t`Start speaking` }}
          </button>
        </section>

        <p v-if="status" class="text-sm py-2" role="status">{{ status }}</p>
        <p v-if="error" class="text-sm py-2 text-red-600" role="alert">
          {{ error }}
        </p>

        <section class="py-4 border-t dark:border-gray-800">
          <label class="flex flex-col gap-1 text-sm">
            {{ t`What was heard (you can also type or correct it)` }}
            <textarea
              v-model="transcript"
              rows="3"
              class="assist-input h-auto py-2"
              @keydown.ctrl.enter="understand"
              @keydown.meta.enter="understand"
            />
          </label>
          <button
            class="assist-btn mt-2"
            :disabled="!transcript.trim()"
            @click="understand"
          >
            {{ t`Understand` }}
          </button>
        </section>

        <section
          v-if="draft"
          class="py-4 border-t dark:border-gray-800 text-sm"
        >
          <h2 class="font-semibold">{{ t`Check the draft` }}</h2>
          <ul
            v-if="draft.warnings.length"
            class="mt-3 border-s-2 border-yellow-500 ps-3 space-y-1"
          >
            <li v-for="w in draft.warnings" :key="w">{{ w }}</li>
          </ul>

          <div class="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
            <label class="flex flex-col gap-1">
              {{ t`Voucher` }}
              <select v-model="draft.type" class="assist-input">
                <option :value="null" disabled>{{ t`Choose` }}</option>
                <option value="SalesInvoice">{{ t`Sales Invoice` }}</option>
                <option value="PurchaseInvoice">
                  {{ t`Purchase Invoice` }}
                </option>
                <option value="PaymentReceive">
                  {{ t`Payment Received` }}
                </option>
                <option value="PaymentPay">{{ t`Payment Made` }}</option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Party` }}
              <input
                v-model="partyName"
                class="assist-input"
                list="assist-voice-parties"
              />
              <span
                v-if="partyName && !partyExists"
                class="text-xs text-gray-500"
              >
                {{ t`A new party will be created` }}
              </span>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Date` }}
              <input v-model="draft.date" type="date" class="assist-input" />
            </label>
          </div>

          <template v-if="isPayment">
            <div class="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
              <label class="flex flex-col gap-1">
                {{ t`Amount` }}
                <input
                  v-model.number="draft.amount"
                  type="number"
                  step="0.01"
                  class="assist-input"
                />
              </label>
              <label class="flex flex-col gap-1">
                {{ t`Mode` }}
                <select v-model="draft.paymentMode" class="assist-input">
                  <option value="Cash">{{ t`Cash` }}</option>
                  <option value="Bank">{{ t`Bank / UPI` }}</option>
                </select>
              </label>
            </div>
          </template>

          <template v-else>
            <table class="mt-4 w-full">
              <thead>
                <tr
                  class="text-start text-gray-500 border-b dark:border-gray-800"
                >
                  <th class="text-start py-1 font-normal">{{ t`Item` }}</th>
                  <th class="text-end py-1 font-normal w-24">{{ t`Qty` }}</th>
                  <th class="text-end py-1 font-normal w-32">{{ t`Rate` }}</th>
                  <th class="w-10"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(line, i) in draft.lines" :key="i">
                  <td class="py-1 pe-2">
                    <input
                      v-model="line.item"
                      class="assist-input w-full"
                      list="assist-voice-items"
                      :placeholder="line.heard"
                    />
                  </td>
                  <td class="py-1 pe-2">
                    <input
                      v-model.number="line.qty"
                      type="number"
                      class="assist-input w-full text-end"
                    />
                  </td>
                  <td class="py-1 pe-2">
                    <input
                      v-model.number="line.rate"
                      type="number"
                      step="0.01"
                      class="assist-input w-full text-end"
                    />
                  </td>
                  <td>
                    <button
                      class="assist-btn danger"
                      :aria-label="t`Remove line`"
                      @click="draft.lines.splice(i, 1)"
                    >
                      ×
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
            <button class="assist-btn mt-1" @click="addLine">
              {{ t`Add line` }}
            </button>

            <div class="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
              <label class="flex flex-col gap-1">
                {{ t`GST rate` }}
                <select v-model="draft.taxRate" class="assist-input">
                  <option :value="null">
                    {{ t`Use each item's own tax` }}
                  </option>
                  <option v-for="r in GST_SLABS" :key="r" :value="r">
                    {{ r }}%
                  </option>
                </select>
              </label>
              <label class="flex items-center gap-2">
                <input v-model="draft.ratesIncludeTax" type="checkbox" />
                {{ t`Rates include GST` }}
              </label>
              <label class="flex items-center gap-2">
                <input v-model="draft.interState" type="checkbox" />
                {{ t`Other state (IGST)` }}
              </label>
            </div>
          </template>

          <button
            class="assist-btn mt-6"
            :disabled="!canCreate || working"
            @click="create"
          >
            {{ t`Create draft` }}
          </button>
        </section>

        <datalist id="assist-voice-parties">
          <option v-for="p in context.parties" :key="p.name" :value="p.name" />
        </datalist>
        <datalist id="assist-voice-items">
          <option v-for="i in context.items" :key="i.name" :value="i.name" />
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
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { GST_SLABS } from '../../../assist/billScan/scannedBill';
import {
  createInvoiceDraft,
  createItem,
  createParty,
  createPaymentDraft,
  loadVoiceContext,
} from '../../../assist/draft/createDraft';
import {
  parseVoiceCommand,
  type VoiceContext,
  type VoiceDraft,
} from '../../../assist/voice/parseCommand';
import type { Recorder, SpeechLanguage } from 'src/utils/assist/speech';

const SETTINGS_KEY = 'ledra.voiceEntry';
const SPEECH_MODELS = [
  { id: 'onnx-community/whisper-base', label: t`Standard (about 80 MB, fast)` },
  { id: 'onnx-community/whisper-small', label: t`Accurate (about 250 MB, better Hindi)` },
];

function loadSettings(): { language?: SpeechLanguage; model?: string } {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as {
      language?: SpeechLanguage;
      model?: string;
    };
  } catch {
    return {};
  }
}

const saved = loadSettings();
const language = ref<SpeechLanguage>(saved.language ?? 'en');
const model = ref(saved.model ?? SPEECH_MODELS[0].id);
const recording = ref(false);
const working = ref(false);
const status = ref('');
const error = ref('');
const transcript = ref('');
const draft = ref<VoiceDraft | null>(null);
const partyName = ref('');
const context = shallowRef<VoiceContext>({ parties: [], items: [], today: '' });
let recorder: Recorder | null = null;

watch([language, model], () => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ language: language.value, model: model.value }));
  } catch {
    // Settings are a convenience only.
  }
});

const isPayment = computed(
  () => draft.value?.type === 'PaymentReceive' || draft.value?.type === 'PaymentPay'
);
const partyExists = computed(() => context.value.parties.some((p) => p.name === partyName.value));
const canCreate = computed(() => {
  const d = draft.value;
  if (!d || !d.type || !partyName.value.trim()) {
    return false;
  }
  if (isPayment.value) {
    return !!d.amount && d.amount > 0;
  }
  return d.lines.length > 0 && d.lines.every((l) => (l.item ?? '').trim() && l.qty && l.rate !== null && l.rate !== undefined);
});

onMounted(loadContext);
onBeforeUnmount(() => recorder?.cancel());

async function loadContext() {
  context.value = await loadVoiceContext(fyo, DateTime.local().toISODate()!);
}

async function toggleRecording() {
  error.value = '';
  const speech = await import('src/utils/assist/speech');
  if (!recording.value) {
    try {
      recorder = new speech.Recorder();
      await recorder.start();
      recording.value = true;
      status.value = t`Listening… press Stop when done.`;
    } catch (e) {
      error.value = t`The microphone could not be opened: ${e instanceof Error ? e.message : String(e)}`;
      status.value = '';
    }
    return;
  }

  recording.value = false;
  working.value = true;
  try {
    const audio = await recorder!.stop();
    recorder = null;
    // Whisper turns silence into words such as "you", so a muted or
    // blocked microphone must be reported, not transcribed.
    if (speech.isSilent(audio)) {
      status.value = '';
      error.value = t`No sound was recorded. Check that the microphone is on and that Ledra may use it (System Settings > Privacy & Security > Microphone).`;
      return;
    }
    status.value = t`Recognising speech…`;
    const text = await speech.transcribe(audio, {
      model: model.value,
      language: language.value,
      onProgress: (p) => {
        if (p.status === 'progress' && p.progress !== undefined) {
          status.value = t`Downloading the speech model (first time only): ${Math.round(p.progress)}%`;
        } else if (p.status === 'ready') {
          status.value = t`Recognising speech…`;
        }
      },
    });
    transcript.value = text;
    status.value = '';
    understand();
  } catch (e) {
    status.value = '';
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    working.value = false;
  }
}

function understand() {
  if (!transcript.value.trim()) {
    return;
  }
  draft.value = parseVoiceCommand(transcript.value, context.value);
  partyName.value = draft.value.party.name ?? titleCase(draft.value.party.heard);
}

function titleCase(text: string) {
  return text.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function addLine() {
  draft.value?.lines.push({ heard: '', item: '', score: 0, qty: 1, rate: null, unit: '' });
}

async function create() {
  const d = draft.value;
  if (!d || !d.type) {
    return;
  }
  working.value = true;
  error.value = '';
  try {
    const role =
      d.type === 'SalesInvoice' || d.type === 'PaymentReceive' ? 'Customer' : 'Supplier';
    let party = partyName.value.trim();
    if (!partyExists.value) {
      party = await createParty(fyo, { name: party, role });
    }

    let result;
    if (d.type === 'PaymentReceive' || d.type === 'PaymentPay') {
      result = await createPaymentDraft(fyo, {
        paymentType: d.type === 'PaymentReceive' ? 'Receive' : 'Pay',
        party,
        amount: d.amount!,
        date: d.date,
        mode: d.paymentMode ?? 'Cash',
      });
    } else {
      const known = new Set(context.value.items.map((i) => i.name));
      const lines = [];
      for (const line of d.lines) {
        let item = (line.item ?? '').trim();
        if (!known.has(item)) {
          item = await createItem(fyo, {
            name: item,
            rate: line.rate ?? undefined,
            unit: line.unit,
            for: d.type === 'SalesInvoice' ? 'Sales' : 'Purchases',
          });
        }
        lines.push({ item, qty: line.qty, rate: line.rate ?? 0, taxRate: d.taxRate });
      }
      result = await createInvoiceDraft(fyo, {
        schemaName: d.type,
        party,
        date: d.date,
        lines,
        interState: d.interState,
        ratesIncludeTax: d.ratesIncludeTax,
      });
    }
    for (const message of result.warnings) {
      showToast({ type: 'warning', message });
    }
    await routeTo(getFormRoute(result.doc.schemaName, result.doc.name!));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    working.value = false;
  }
}
</script>

<style src="./assist.css"></style>
