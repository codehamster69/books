<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Payslips`">
      <Button type="primary" :disabled="!selected.length" @click="print(false)">
        {{ t`Save as PDF` }}
      </Button>
      <Button type="primary" :disabled="!selected.length" @click="print(true)">
        {{ t`Print` }}
      </Button>
    </PageHeader>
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
          <label v-if="runs.length" class="flex flex-col gap-1 w-72">
            {{ t`Pay run` }}
            <select v-model="payRun" :class="inputClass" @change="load">
              <option v-for="run in runs" :key="run.name" :value="run.name">
                {{ run.label }}
              </option>
            </select>
          </label>
          <p v-else-if="loaded" class="text-gray-600 dark:text-gray-400">
            {{ t`Submit a pay run first. Its payslips will show here.` }}
          </p>
          <p v-if="errorMessage" class="mt-3 text-red-600" role="alert">
            {{ errorMessage }}
          </p>
        </section>

        <section v-if="slips.length" class="py-5">
          <table class="w-full">
            <thead>
              <tr class="border-b dark:border-gray-800">
                <th class="py-1 w-8">
                  <input
                    type="checkbox"
                    :checked="selected.length === slips.length"
                    :aria-label="t`Select all`"
                    @change="toggleAll"
                  />
                </th>
                <th class="py-1 text-start">{{ t`Employee` }}</th>
                <th class="py-1 text-end">{{ t`Net pay` }}</th>
                <th class="py-1"></th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="slip in slips"
                :key="slip.employee"
                class="border-b dark:border-gray-800"
              >
                <td class="py-1">
                  <input
                    v-model="ticked"
                    type="checkbox"
                    :value="slip.employee"
                    :aria-label="t`Select ${slip.employee}`"
                  />
                </td>
                <td class="py-1">{{ slip.employee }}</td>
                <td class="py-1 text-end">{{ money(slip.net) }}</td>
                <td class="py-1 text-end whitespace-nowrap">
                  <Button class="me-2" @click="preview = slip.employee">
                    {{ t`View` }}
                  </Button>
                  <Button
                    v-if="slip.email && emailReady"
                    :disabled="!!sending"
                    :title="slip.email"
                    @click="email(slip)"
                  >
                    {{ sending === slip.employee ? t`Sending...` : t`Email` }}
                  </Button>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!emailReady" class="mt-2 text-gray-600 dark:text-gray-400">
            {{ t`To email payslips, set up your email in Settings.` }}
          </p>
        </section>

        <section v-if="previewHtml" class="py-5 overflow-x-auto">
          <div class="border w-max bg-white" v-html="previewHtml"></div>
        </section>
      </div>
    </div>
  </div>
</template>
<script lang="ts">
import { t } from 'fyo';
import {
  getMonthLabel,
  getPostedRuns,
} from 'models/regionalModels/in/payroll/data';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { handleErrorWithDialog } from 'src/errorHandling';
import { showToast } from 'src/utils/interactive';
import {
  constructPrintDocument,
  getPathAndMakePDF,
} from 'src/utils/printTemplates';
import { getPayslipHtml, getPayslipsHtml } from 'utils/payslip';
import { defineComponent } from 'vue';
import {
  loadPayslips,
  PayslipRow,
} from '../../regional/in/payroll-files/payslips';

// A4 in cm, and the CSS that tells the print dialog so.
const width = 21;
const height = 29.7;
const pageStyle = '<style>@page { size: A4; margin: 0 }</style>';

type PayslipsData = {
  inputClass: string;
  runs: { name: string; label: string }[];
  payRun: string;
  slips: PayslipRow[];
  ticked: string[];
  preview: string;
  sending: string;
  emailReady: boolean;
  loaded: boolean;
  errorMessage: string;
};

export default defineComponent({
  name: 'Payslips',
  components: { PageHeader, Button },
  data(): PayslipsData {
    return {
      inputClass: 'h-8 field-box px-3 bg-transparent dark:text-gray-100',
      runs: [],
      payRun: '',
      slips: [],
      ticked: [],
      preview: '',
      sending: '',
      emailReady: false,
      loaded: false,
      errorMessage: '',
    };
  },
  computed: {
    selected(): PayslipRow[] {
      return this.slips.filter((slip) => this.ticked.includes(slip.employee));
    },
    previewHtml(): string {
      const slip = this.slips.find((s) => s.employee === this.preview);
      return slip ? getPayslipHtml(slip) : '';
    },
  },
  async activated() {
    try {
      const smtp = await ipc.getSmtpSettings();
      this.emailReady = !!smtp?.host && smtp.hasPassword;
      const runs = (await getPostedRuns(this.fyo)).reverse();
      this.runs = runs.map(({ name, month }) => ({
        name,
        label: `${getMonthLabel(month)} (${name})`,
      }));
      const wanted = [this.$route.query.payRun, this.payRun].find((name) =>
        runs.some((run) => run.name === name)
      );
      this.payRun = String(wanted ?? runs[0]?.name ?? '');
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
    money(amount: number): string {
      return this.fyo.format(this.fyo.pesa(amount), 'Currency');
    },
    async load() {
      const { payRun } = this;
      this.loaded = false;
      this.errorMessage = '';
      try {
        const slips = await loadPayslips(this.fyo, payRun);
        if (payRun !== this.payRun) {
          return;
        }
        this.slips = slips;
        this.ticked = slips.map((slip) => slip.employee);
        this.preview = slips[0]?.employee ?? '';
        this.loaded = true;
      } catch (error) {
        this.slips = [];
        this.showError(error);
      }
    },
    toggleAll() {
      this.ticked =
        this.selected.length === this.slips.length
          ? []
          : this.slips.map((slip) => slip.employee);
    },
    async print(shouldPrint: boolean) {
      const [first] = this.selected;
      try {
        await getPathAndMakePDF(
          t`Payslips ${first.monthLabel}`,
          pageStyle + getPayslipsHtml(this.selected),
          width,
          height,
          shouldPrint
        );
      } catch (error) {
        await handleErrorWithDialog(error);
      }
    },
    async email(slip: PayslipRow) {
      this.sending = slip.employee;
      try {
        const subject = t`Payslip for ${slip.monthLabel}`;
        const result = await ipc.sendEmail({
          to: [slip.email],
          subject: `${subject} - ${slip.company}`,
          text: t`Your payslip for ${slip.monthLabel} is attached.`,
          attachments: [
            {
              filename: `${subject} ${slip.employee}`,
              html: constructPrintDocument(pageStyle + getPayslipHtml(slip)),
              width,
              height,
            },
          ],
        });
        if (!result.ok) {
          throw new Error(result.error ?? t`Sending failed.`);
        }
        showToast({ type: 'success', message: t`Email sent to ${slip.email}` });
      } catch (error) {
        await handleErrorWithDialog(error);
      } finally {
        this.sending = '';
      }
    },
  },
});
</script>
