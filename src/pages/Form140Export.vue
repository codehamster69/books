<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="labels.title" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <div class="flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Tax year` }}
              <select v-model.number="taxYear" :class="inputClass">
                <option v-for="year in years" :key="year" :value="year">
                  {{ year }}-{{ String(year + 1).slice(2) }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ t`Quarter` }}
              <select v-model.number="quarter" :class="inputClass">
                <option :value="1">{{ t`Q1 (Apr to Jun)` }}</option>
                <option :value="2">{{ t`Q2 (Jul to Sep)` }}</option>
                <option :value="3">{{ t`Q3 (Oct to Dec)` }}</option>
                <option :value="4">{{ t`Q4 (Jan to Mar)` }}</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-sm">
              {{ labels.token }}
              <input
                v-model="previousToken"
                type="text"
                maxlength="15"
                :class="inputClass"
              />
            </label>
            <Button :disabled="loading" @click="check">
              {{ t`Check` }}
            </Button>
          </div>
          <p class="mt-2 text-sm text-gray-600 dark:text-gray-400">
            {{
              t`Company, TAN and person responsible come from Accounting Settings (TDS section) and Print Settings.`
            }}
          </p>
          <p v-if="errorMessage" class="mt-3 text-sm text-red-600">
            {{ errorMessage }}
          </p>
        </section>

        <section v-if="checked" class="py-5 text-sm">
          <div v-if="problems.length">
            <h2 class="font-semibold text-red-600">
              {{ t`Fix these before making the file` }}
            </h2>
            <ul class="mt-2 space-y-1">
              <li v-for="(problem, i) in problems" :key="i">
                <button
                  v-if="problem.schemaName && problem.name"
                  class="underline text-start"
                  @click="open(problem.schemaName, problem.name)"
                >
                  {{ problem.message }}
                </button>
                <span v-else>{{ problem.message }}</span>
              </li>
            </ul>
            <Button class="mt-3" @click="openSettings">
              {{ t`Open Accounting Settings` }}
            </Button>
          </div>
          <div v-else>
            <p>
              {{ labels.summary }}
            </p>
            <Button class="mt-3" @click="save">
              {{ labels.save }}
            </Button>
            <p class="mt-2 text-gray-600 dark:text-gray-400">
              {{
                t`Validate the file with Protean's File Validation Utility (FVU 1.2) and upload the result on the e-filing portal or at a TIN facilitation centre.`
              }}
            </p>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import { ModelNameEnum } from 'models/types';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import {
  getSavePath,
  openSettings as goToSettings,
  routeTo,
} from 'src/utils/ui';
import { computed, PropType, ref, shallowRef, watch } from 'vue';
import type {
  Form140Problem,
  Form140Statement,
} from '../../regional/in/tds-rules/form140';
import {
  buildForm140,
  getForm140FileName,
  getForm140Problems,
} from '../../regional/in/tds-rules/form140';
import { loadForm140 } from '../../regional/in/tds-rules/form140Data';
import { getFinancialYearStart } from '../../regional/in/tds-rules/index';
import {
  buildForm143,
  getForm143FileName,
  getForm143Problems,
} from '../../regional/in/tcs-rules/form143';
import { loadForm143 } from '../../regional/in/tcs-rules/form143Data';
import {
  buildForm138,
  getForm138FileName,
  getForm138Problems,
} from '../../regional/in/payroll-files/form138';
import { loadForm138 } from '../../regional/in/payroll-files/form138Data';
import { localDay } from 'utils/localDay';

const props = defineProps({
  form: { type: String as PropType<'138' | '140' | '143'>, default: '140' },
});
const forms = {
  '138': {
    load: loadForm138,
    getProblems: getForm138Problems,
    build: buildForm138,
    getFileName: getForm138FileName,
  },
  '140': {
    load: loadForm140,
    getProblems: getForm140Problems,
    build: buildForm140,
    getFileName: getForm140FileName,
  },
  '143': {
    load: loadForm143,
    getProblems: getForm143Problems,
    build: buildForm143,
    getFileName: getForm143FileName,
  },
};
const handler = computed(() => forms[props.form]);

const inputClass =
  'h-8 field-box px-3 bg-transparent dark:text-gray-100 dark:bg-gray-900';

const today = localDay(new Date());
const currentYear = Number(getFinancialYearStart(today).slice(0, 4));
const years = [currentYear, currentYear - 1].filter((year) => year >= 2026);
if (!years.length) {
  years.push(2026);
}
// The quarter that ended last is the one usually filed.
const month = Number(today.slice(5, 7));
const lastQuarter =
  month >= 4 && month <= 6 ? 4 : month <= 3 ? 3 : Math.floor((month - 4) / 3);
const taxYear = ref(
  lastQuarter === 4 && years.includes(currentYear - 1)
    ? currentYear - 1
    : years[0]
);
const quarter = ref<1 | 2 | 3 | 4>((lastQuarter || 1) as 1 | 2 | 3 | 4);
const previousToken = ref('');

const loading = ref(false);
const checked = ref(false);
const errorMessage = ref('');
const problems = ref<Form140Problem[]>([]);
const statement = shallowRef<Form140Statement | null>(null);

const deductees = computed(
  () => statement.value?.challans.flatMap((challan) => challan.deductees) ?? []
);
const challanCount = computed(() => statement.value?.challans.length ?? 0);
const deducteeCount = computed(() => deductees.value.length);
const taxTotal = computed(() =>
  fyo.format(
    deductees.value.reduce((total, row) => total + row.tax, 0),
    'Currency'
  )
);

const labels = computed(() => {
  if (props.form === '138') {
    return {
      title: t`Salary TDS Return (Form 138)`,
      token: t`Token of previous Form 138 (if filed)`,
      summary: t`${challanCount.value} challans and ${deducteeCount.value} employee entries, TDS ${taxTotal.value}.`,
      save: t`Save Form 138 file`,
    };
  }
  return props.form === '143'
    ? {
        title: t`TCS Return (Form 143)`,
        token: t`Token of previous Form 143 (if filed)`,
        summary: t`${challanCount.value} challans and ${deducteeCount.value} collectee entries, TCS ${taxTotal.value}.`,
        save: t`Save Form 143 file`,
      }
    : {
        title: t`TDS Return (Form 140)`,
        token: t`Token of previous Form 140 (if filed)`,
        summary: t`${challanCount.value} challans and ${deducteeCount.value} deductee entries, TDS ${taxTotal.value}.`,
        save: t`Save Form 140 file`,
      };
});

// The same page serves both forms; start fresh when switching.
watch(
  () => props.form,
  () => {
    checked.value = false;
    statement.value = null;
    problems.value = [];
  }
);

async function check() {
  loading.value = true;
  errorMessage.value = '';
  checked.value = false;
  try {
    const loaded = await handler.value.load(fyo, {
      taxYear: taxYear.value,
      quarter: quarter.value,
      previousToken: previousToken.value.trim(),
    });
    statement.value = loaded.statement;
    problems.value = [
      ...loaded.problems,
      ...handler.value.getProblems(loaded.statement),
    ];
    checked.value = true;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!statement.value || problems.value.length) {
    return;
  }
  const name = handler.value.getFileName(statement.value).replace(/\.txt$/, '');
  const { canceled, filePath } = await getSavePath(name, 'txt');
  if (canceled || !filePath) {
    return;
  }
  await ipc.saveData(handler.value.build(statement.value), filePath);
  showToast({ type: 'success', message: t`File saved`, duration: 'short' });
}

async function open(schemaName: string, name: string) {
  await routeTo(`/edit/${schemaName}/${name}`);
}

async function openSettings() {
  await goToSettings(ModelNameEnum.AccountingSettings);
}
</script>
