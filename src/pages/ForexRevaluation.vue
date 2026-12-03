<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Forex Revaluation`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{
              t`Open bills in foreign currency are revalued at the rates below. The gain or loss is posted on the date and reversed the next day.`
            }}
          </p>
          <div class="mt-3 flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Revaluation date` }}
              <input
                v-model="date"
                type="date"
                :class="inputClass"
                @change="loadCurrencies"
              />
            </label>
            <label
              v-for="currency in currencies"
              :key="currency"
              class="flex flex-col gap-1 text-sm"
            >
              {{ t`1 ${currency} in ${baseCurrency}` }}
              <input
                v-model.number="rates[currency]"
                type="number"
                min="0"
                step="0.0001"
                :class="inputClass"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Gain or loss account` }}
              <input v-model="account" type="text" :class="inputClass" />
            </label>
            <Button
              :disabled="loading || !currencies.length"
              @click="calculate"
            >
              {{ t`Calculate` }}
            </Button>
          </div>
          <p
            v-if="loaded && !currencies.length"
            class="mt-3 text-sm text-gray-600 dark:text-gray-400"
          >
            {{ t`No open bills in foreign currency on this date.` }}
          </p>
          <p v-if="errorMessage" class="mt-3 text-sm text-red-600">
            {{ errorMessage }}
          </p>
        </section>

        <section v-if="lines.length" class="py-5 text-sm">
          <table class="w-full">
            <thead>
              <tr class="text-start text-gray-600 dark:text-gray-400">
                <th class="py-1 text-start font-normal">{{ t`Bill` }}</th>
                <th class="py-1 text-start font-normal">{{ t`Party` }}</th>
                <th class="py-1 text-end font-normal">{{ t`Due` }}</th>
                <th class="py-1 text-end font-normal">{{ t`Booked` }}</th>
                <th class="py-1 text-end font-normal">{{ t`Revalued` }}</th>
                <th class="py-1 text-end font-normal">{{ t`Gain / Loss` }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="line in lines" :key="line.name">
                <td class="py-1">
                  <button
                    class="underline"
                    @click="open(line.schemaName, line.name)"
                  >
                    {{ line.name }}
                  </button>
                </td>
                <td class="py-1">{{ line.party }}</td>
                <td class="py-1 text-end">
                  {{ line.currency }} {{ line.foreignOutstanding.toFixed(2) }}
                </td>
                <td class="py-1 text-end">
                  {{ money(line.bookedOutstanding) }}
                </td>
                <td class="py-1 text-end">{{ money(line.revalued) }}</td>
                <td
                  class="py-1 text-end"
                  :class="line.gain < 0 ? 'text-red-600' : ''"
                >
                  {{ money(line.gain) }}
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr class="border-t dark:border-gray-800 font-semibold">
                <td class="py-1" colspan="5">{{ t`Net gain / loss` }}</td>
                <td
                  class="py-1 text-end"
                  :class="netGain < 0 ? 'text-red-600' : ''"
                >
                  {{ money(netGain) }}
                </td>
              </tr>
            </tfoot>
          </table>
          <Button class="mt-4" :disabled="loading || posted" @click="post">
            {{ t`Post revaluation` }}
          </Button>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import {
  DEFAULT_EXCHANGE_ACCOUNT,
  getOpenForeignBills,
  getRevaluation,
  postRevaluation,
  RevaluationLine,
} from 'models/baseModels/JournalEntry/forexRevaluation';
import { ModelNameEnum } from 'models/types';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import { routeTo } from 'src/utils/ui';
import { computed, onMounted, ref } from 'vue';

const inputClass =
  'h-8 rounded-md border px-2 bg-transparent dark:border-gray-700 dark:text-gray-100 dark:bg-gray-900';

const baseCurrency = fyo.singles.SystemSettings?.currency ?? 'INR';
const date = ref(new Date().toISOString().slice(0, 10));
const account = ref(DEFAULT_EXCHANGE_ACCOUNT);
const currencies = ref<string[]>([]);
const rates = ref<Record<string, number>>({});
const lines = ref<RevaluationLine[]>([]);
const loading = ref(false);
const loaded = ref(false);
const posted = ref(false);
const errorMessage = ref('');

const netGain = computed(
  () => Math.round(lines.value.reduce((s, l) => s + l.gain, 0) * 100) / 100
);
const money = (value: number) => fyo.format(fyo.pesa(value), 'Currency');

async function loadCurrencies() {
  errorMessage.value = '';
  lines.value = [];
  posted.value = false;
  const bills = await getOpenForeignBills(fyo, date.value);
  const found: Record<string, number> = {};
  // Start each currency at the rate of its latest bill.
  for (const bill of bills) {
    found[bill.currency] = bill.exchangeRate;
  }
  currencies.value = Object.keys(found).sort();
  rates.value = { ...found, ...rates.value };
  loaded.value = true;
}

async function calculate() {
  loading.value = true;
  errorMessage.value = '';
  posted.value = false;
  try {
    lines.value = await getRevaluation(fyo, date.value, rates.value);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function post() {
  loading.value = true;
  errorMessage.value = '';
  try {
    const names = await postRevaluation(
      fyo,
      date.value,
      lines.value,
      account.value.trim()
    );
    posted.value = true;
    showToast({
      type: 'success',
      message: t`Posted ${names[0]} and its reversal ${names[1]}`,
      duration: 'long',
    });
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function open(schemaName: ModelNameEnum | string, name: string) {
  await routeTo(`/edit/${schemaName}/${name}`);
}

onMounted(loadCurrencies);
</script>
