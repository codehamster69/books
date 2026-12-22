<template>
  <div class="h-screen" style="width: var(--w-desk)">
    <PageHeader :title="t`Home`">
      <PeriodSelector
        class="px-3"
        :value="period"
        :options="['This Year', 'This Quarter', 'This Month', 'YTD']"
        @change="(value) => (period = value)"
      />
    </PageHeader>

    <div
      class="overflow-auto custom-scroll custom-scroll-thumb1"
      style="height: calc(100vh - var(--h-row-largest) - 1px)"
    >
      <div class="rise mx-auto pb-8" style="max-width: 72rem">
        <ComplianceNotice class="mx-6 mt-4" />
        <MoneySummary />
        <QuickTasks />
        <div class="grid grid-cols-2 gap-3 px-6 py-2">
          <UnpaidInvoices
            :schema-name="'SalesInvoice'"
            :common-period="period"
            :dark-mode="darkMode"
            class="panel"
            @period-change="handlePeriodChange"
          />
          <UnpaidInvoices
            :schema-name="'PurchaseInvoice'"
            :common-period="period"
            :dark-mode="darkMode"
            class="panel"
            @period-change="handlePeriodChange"
          />
        </div>
        <Cashflow
          class="px-6 py-5"
          :common-period="period"
          :dark-mode="darkMode"
          @period-change="handlePeriodChange"
        />
        <div class="grid grid-cols-2 gap-8 px-6 pt-5 border-t border-line">
          <ProfitAndLoss
            :common-period="period"
            :dark-mode="darkMode"
            @period-change="handlePeriodChange"
          />
          <Expenses
            :common-period="period"
            :dark-mode="darkMode"
            @period-change="handlePeriodChange"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import ComplianceNotice from 'src/components/ComplianceNotice.vue';
import PageHeader from 'src/components/PageHeader.vue';
import UnpaidInvoices from './UnpaidInvoices.vue';
import Cashflow from './Cashflow.vue';
import Expenses from './Expenses.vue';
import MoneySummary from './MoneySummary.vue';
import QuickTasks from './QuickTasks.vue';
import PeriodSelector from './PeriodSelector.vue';
import ProfitAndLoss from './ProfitAndLoss.vue';
import { docsPathRef } from 'src/utils/refs';

export default {
  name: 'Dashboard',
  components: {
    PageHeader,
    ComplianceNotice,
    Cashflow,
    ProfitAndLoss,
    Expenses,
    PeriodSelector,
    MoneySummary,
    QuickTasks,
    UnpaidInvoices,
  },
  props: {
    darkMode: { type: Boolean, default: false },
  },
  data() {
    return { period: 'This Year' };
  },
  activated() {
    docsPathRef.value = 'books/dashboard';
  },
  deactivated() {
    docsPathRef.value = '';
  },
  methods: {
    handlePeriodChange(period) {
      if (period === this.period) {
        return;
      }

      this.period = '';
    },
  },
};
</script>
<style scoped>
.panel {
  border: 1px solid var(--line);
  border-radius: 14px;
}
</style>
