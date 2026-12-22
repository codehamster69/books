<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`PF, ESI and Tax for the Month`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div
        class="
          max-w-5xl
          mx-auto
          px-6
          pb-10
          divide-y
          dark:divide-gray-800
          text-sm text-gray-900
          dark:text-gray-100
        "
      >
        <section class="py-5">
          <label class="flex flex-col gap-1 w-56">
            {{ t`Month` }}
            <select v-model="month" :class="inputClass" @change="load">
              <option v-for="m in months" :key="m.value" :value="m.value">
                {{ m.label }}
              </option>
            </select>
          </label>
          <p v-if="loaded && !rows.length" class="mt-4 text-gray-600">
            {{ t`No pay run is posted for this month yet.` }}
          </p>
        </section>

        <section v-if="rows.length" class="py-5">
          <h2 class="font-semibold">{{ t`What to pay` }}</h2>
          <table v-if="dues.length" class="mt-2 w-full">
            <thead>
              <tr class="border-b dark:border-gray-800">
                <th class="py-1 text-start">{{ t`Payment` }}</th>
                <th class="py-1 text-end">{{ t`To pay` }}</th>
                <th class="py-1 text-end">{{ t`Paid` }}</th>
                <th class="py-1 ps-6 text-start">{{ t`Pay by` }}</th>
                <th class="py-1"></th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="due in dues"
                :key="due.kind"
                class="border-b dark:border-gray-800"
              >
                <td class="py-1">{{ kindNames[due.kind] }}</td>
                <td class="py-1 text-end">{{ money(getLeft(due)) }}</td>
                <td class="py-1 text-end">{{ money(due.paid) }}</td>
                <td
                  class="py-1 ps-6"
                  :class="isLate(due) ? 'text-red-600' : ''"
                >
                  {{ getDueDate(due) }}
                </td>
                <td class="py-1 text-end">
                  <Button
                    v-if="canPay && getLeft(due) > 0"
                    @click="recordPayment(due.kind)"
                  >
                    {{ t`Record payment` }}
                  </Button>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="mt-2">{{ t`Nothing is owed for this month.` }}</p>
        </section>

        <section v-if="rows.length" class="py-5">
          <h2 class="font-semibold">{{ t`Files to upload` }}</h2>
          <div class="divide-y dark:divide-gray-800">
            <div v-for="file in files" :key="file.key" class="py-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <h3>{{ file.title }}</h3>
                <Button :disabled="file.disabled" @click="save(file)">
                  {{ t`Save file` }}
                </Button>
              </div>
              <p class="mt-1 text-gray-600 dark:text-gray-400">
                {{ file.help }}
              </p>
              <ul v-if="file.problems.length" class="mt-2 space-y-1">
                <li v-for="(problem, i) in file.problems" :key="i">
                  <button
                    class="underline text-start text-red-600"
                    @click="openEmployee(problem.employee)"
                  >
                    {{ problem.message }}
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </section>
        <p v-if="errorMessage" class="py-3 text-red-600" role="alert">
          {{ errorMessage }}
        </p>
      </div>
    </div>
  </div>
</template>
<script lang="ts">
import { t } from 'fyo';
import { DateTime } from 'luxon';
import {
  Dues,
  DuesKind,
  getMonthLabel,
  getMonthOptions,
  getPostedRuns,
} from 'models/regionalModels/in/payroll/data';
import { ModelNameEnum } from 'models/types';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { showToast } from 'src/utils/interactive';
import { can } from 'src/utils/session';
import { getSavePath } from 'src/utils/ui';
import { generateCSV, guardFormulas } from 'utils/csvParser';
import { generateXLS } from 'utils/xls';
import { defineComponent } from 'vue';
import {
  buildEcr,
  FileProblem,
  getBankProblems,
  getBankRows,
  getEcrProblems,
  getEsiProblems,
  getEsiRows,
  PayrollFileRow,
} from '../../regional/in/payroll-files/files';
import { getDues, loadMonthFiles } from '../../regional/in/payroll-files/load';

type UploadFile = {
  key: string;
  title: string;
  help: string;
  extension: string;
  problems: FileProblem[];
  disabled: boolean;
  build: () => string | Uint8Array;
};

type PayrollFilesData = {
  inputClass: string;
  month: string;
  months: { value: string; label: string }[];
  rows: PayrollFileRow[];
  dues: Dues[];
  loaded: boolean;
  errorMessage: string;
};

export default defineComponent({
  name: 'PayrollFiles',
  components: { PageHeader, Button },
  data(): PayrollFilesData {
    return {
      inputClass: 'h-8 field-box px-3 bg-transparent dark:text-gray-100',
      month: '',
      months: [],
      rows: [],
      dues: [],
      loaded: false,
      errorMessage: '',
    };
  },
  computed: {
    canPay(): boolean {
      return can('create', ModelNameEnum.PayrollDues);
    },
    kindNames(): Record<DuesKind, string> {
      return {
        PF: t`Provident Fund`,
        ESI: t`ESI`,
        PT: t`Professional Tax`,
        LWF: t`Labour Welfare Fund`,
        TDS: t`Income Tax (TDS)`,
      };
    },
    files(): UploadFile[] {
      const { rows, month } = this;
      const ecr = buildEcr(rows);
      const ecrProblems = getEcrProblems(rows);
      const esiRows = getEsiRows(rows, month);
      const esiProblems = getEsiProblems(rows);
      const bankRows = getBankRows(rows, month);
      return [
        {
          key: 'ECR',
          title: t`PF return (ECR), a .txt file`,
          help: t`Upload this file on the EPFO unified portal.`,
          extension: 'txt',
          problems: ecrProblems,
          disabled: !ecr || ecrProblems.length > 0,
          build: () => ecr,
        },
        {
          key: 'ESI',
          title: t`ESI contribution, a .xls file`,
          help: t`Upload this file on the ESIC portal. Try the layout with one month first.`,
          extension: 'xls',
          problems: esiProblems,
          disabled: esiRows.length < 2 || esiProblems.length > 0,
          build: () => generateXLS('Sheet1', esiRows),
        },
        {
          key: 'Bank',
          title: t`Bank payment list, a .csv file`,
          help: t`Upload this file in your bank's bulk payment page. Employees listed below are left out of it.`,
          extension: 'csv',
          problems: getBankProblems(rows),
          disabled: bankRows.length < 2,
          build: () => generateCSV(guardFormulas(bankRows)),
        },
      ];
    },
  },
  async activated() {
    try {
      const runs = await getPostedRuns(this.fyo);
      const query = this.$route.query.month;
      this.month =
        (typeof query === 'string' && query) ||
        this.month ||
        (runs[runs.length - 1]?.month ?? DateTime.now().toFormat('yyyy-MM'));
      const months = getMonthOptions();
      if (!months.some(({ value }) => value === this.month)) {
        months.push({ value: this.month, label: getMonthLabel(this.month) });
      }
      this.months = months;
      await this.load();
    } catch (error) {
      this.showError(error);
    }
  },
  methods: {
    showError(error: unknown) {
      this.errorMessage =
        error instanceof Error ? error.message : String(error);
    },
    async load() {
      const { month } = this;
      this.loaded = false;
      this.errorMessage = '';
      try {
        const rows = await loadMonthFiles(this.fyo, month);
        const dues = await getDues(this.fyo, month);
        // Another month may have been chosen meanwhile.
        if (month !== this.month) {
          return;
        }
        this.rows = rows;
        this.dues = dues.filter((due) => due.amount > 0 || due.paid > 0);
        this.loaded = true;
      } catch (error) {
        this.rows = [];
        this.showError(error);
      }
    },
    money(amount: number): string {
      return this.fyo.format(this.fyo.pesa(amount), 'Currency');
    },
    getLeft(due: Dues): number {
      return Math.max(0, due.amount - due.paid);
    },
    isLate(due: Dues): boolean {
      return (
        !!due.dueDate &&
        this.getLeft(due) > 0 &&
        due.dueDate < DateTime.now().toISODate()
      );
    },
    getDueDate(due: Dues): string {
      return due.dueDate
        ? this.fyo.format(DateTime.fromISO(due.dueDate).toJSDate(), 'Date')
        : t`Depends on your state`;
    },
    async recordPayment(kind: DuesKind) {
      try {
        const doc = this.fyo.doc.getNewDoc(ModelNameEnum.PayrollDues);
        await doc.set('kind', kind);
        await doc.set('month', this.month);
        await this.$router.push(`/edit/${doc.schemaName}/${doc.name!}`);
      } catch (error) {
        this.showError(error);
      }
    },
    async openEmployee(name: string) {
      await this.$router.push(`/edit/Employee/${encodeURIComponent(name)}`);
    },
    async save(file: UploadFile) {
      try {
        const { canceled, filePath } = await getSavePath(
          `${file.key}-${this.month}`,
          file.extension
        );
        if (canceled || !filePath) {
          return;
        }
        await ipc.saveData(file.build(), filePath);
        showToast({
          type: 'success',
          message: t`File saved`,
          duration: 'short',
        });
      } catch (error) {
        this.showError(error);
      }
    },
  },
});
</script>
