<template>
  <div
    v-if="step"
    class="px-4 py-3 border-b border-line flex items-center gap-3 text-base"
    data-testid="next-step"
    role="status"
  >
    <svg
      v-if="step.done"
      :key="step.text"
      viewBox="0 0 24 24"
      class="w-5 h-5 flex-shrink-0"
      fill="none"
      stroke="var(--mark)"
      stroke-width="4"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path class="draw" pathLength="1" d="M4 13 L10 19 L21 6" />
    </svg>
    <div class="dark:text-gray-25">
      <p>{{ step.text }}</p>
      <p v-for="note in notes" :key="note" class="mt-1 text-attention">
        {{ note }}
      </p>
    </div>
    <button
      v-if="step.action"
      class="link font-semibold ms-auto whitespace-nowrap"
      data-testid="next-step-action"
      @click="step?.action?.()"
    >
      {{ step.actionLabel }}
    </button>
  </div>
</template>
<script lang="ts">
import { t } from 'fyo';
import { Doc } from 'fyo/model/doc';
import { DateTime } from 'luxon';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import {
  getMakePaymentAction,
  getMakeStockTransferAction,
} from 'models/helpers';
import { getUnpaidSalaries } from 'models/regionalModels/in/payroll/data';
import {
  makeSalaryPayment,
  PayRun,
} from 'models/regionalModels/in/payroll/PayRun';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { fyo } from 'src/initFyo';
import { getLateText } from 'src/utils/openBills';
import { can } from 'src/utils/session';
import { defineComponent } from 'vue';

type Step = {
  text: string;
  done?: boolean;
  actionLabel?: string;
  action?: () => unknown;
};

const PAYABLE = [ModelNameEnum.SalesInvoice, ModelNameEnum.PurchaseInvoice];

/** Says in plain words where a record stands and what to do next. */
export default defineComponent({
  name: 'NextStep',
  props: { doc: { type: Doc, required: true } },
  data: () => ({ salariesDue: false }),
  computed: {
    notes(): string[] {
      return this.doc instanceof PayRun && !this.doc.isSubmitted
        ? this.doc.notes
        : [];
    },
    step(): Step | null {
      const doc = this.doc;
      if (doc.isCancelled) {
        return { text: t`Cancelled. It no longer counts in your books.` };
      }

      if (doc.canSave) {
        return { text: t`Not saved yet. Press Save to keep it.` };
      }

      if (doc.canSubmit) {
        return {
          text: t`Saved as a draft. Press Submit to add it to your books.`,
        };
      }

      if (doc.schemaName === ModelNameEnum.PayRun && doc.isSubmitted) {
        if (this.salariesDue) {
          return {
            text: t`The salaries are in your books but not paid yet.`,
            actionLabel: t`Pay salaries`,
            action: () => makeSalaryPayment(doc, this.$router),
          };
        }
        return {
          text: t`The salaries are paid. Print the payslips, then pay PF, ESI and tax.`,
          actionLabel: t`Pay PF, ESI and tax`,
          action: () =>
            this.$router.push(`/payroll-files?month=${doc.month as string}`),
        };
      }

      if (
        doc instanceof Invoice &&
        doc.isSubmitted &&
        PAYABLE.includes(doc.schemaName as ModelNameEnum)
      ) {
        return this.getInvoiceStep(doc);
      }

      return null;
    },
  },
  watch: {
    // Immediate: `activated` does not run when the document arrives late.
    doc: { handler: 'loadSalariesDue', immediate: true },
    'doc.submitted'() {
      // Just submitted, so nothing can be paid yet. A change of `doc` runs
      // loadSalariesDue as well, which then has the last word.
      this.salariesDue = !!this.doc.submitted;
    },
  },
  async activated() {
    await this.loadSalariesDue();
  },
  methods: {
    async loadSalariesDue() {
      if (this.doc instanceof PayRun && this.doc.isSubmitted) {
        const unpaid = await getUnpaidSalaries(fyo, String(this.doc.name));
        this.salariesDue = [...unpaid.values()].some((amount) => amount > 0);
      }
    },
    getInvoiceStep(doc: Invoice): Step | null {
      const outstanding = doc.outstandingAmount as Money;
      if (doc.isReturn || (doc.isReturned && outstanding.isZero())) {
        return null;
      }

      const isSales = doc.schemaName === ModelNameEnum.SalesInvoice;
      const moveGoods = getMakeStockTransferAction(
        fyo,
        doc.schemaName as ModelNameEnum.SalesInvoice
      );
      if (
        outstanding.isZero() &&
        doc.stockNotTransferred &&
        moveGoods.condition?.(doc)
      ) {
        const step: Step = {
          text: isSales
            ? t`Paid in full, but the goods are not marked as sent yet.`
            : t`Paid in full, but the goods are not marked as received yet.`,
        };
        if (can('create', doc.stockTransferSchemaName)) {
          step.actionLabel = isSales
            ? t`Record goods sent`
            : t`Record goods received`;
          step.action = () => moveGoods.action(doc, this.$router);
        }
        return step;
      }

      if (outstanding.isZero()) {
        return { text: t`Paid in full. Nothing left to do.`, done: true };
      }

      const party = String(doc.party ?? '');
      const amount = fyo.format(outstanding, 'Currency');
      const late = this.getDaysLate(doc);
      let text = isSales
        ? t`${party} still has to pay you ${amount}.`
        : t`You still have to pay ${party} ${amount}.`;
      if (late > 0) {
        text += ` (${getLateText(late)})`;
      }

      if (!can('create', ModelNameEnum.Payment)) {
        return { text };
      }

      return {
        text,
        actionLabel: isSales ? t`Record money received` : t`Record money paid`,
        action: () => getMakePaymentAction(fyo).action(doc, this.$router),
      };
    },
    getDaysLate(doc: Invoice): number {
      const due = doc.get('dueDate');
      if (!(due instanceof Date)) {
        return 0;
      }

      const today = DateTime.local().startOf('day');
      const dueDay = DateTime.fromJSDate(due).startOf('day');
      return Math.floor(today.diff(dueDay, 'days').days);
    },
  },
});
</script>
