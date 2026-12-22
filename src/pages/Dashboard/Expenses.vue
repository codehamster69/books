<template>
  <div class="flex flex-col h-full">
    <SectionHeader>
      <template #title>{{ t`Where your money goes` }}</template>
      <template #action>
        <PeriodSelector :value="period" @change="(value) => (period = value)" />
      </template>
    </SectionHeader>

    <ul v-if="hasData" class="mt-4 flex flex-col gap-4 dark:text-gray-25">
      <li v-for="(d, i) in expenses" :key="d.account">
        <div class="flex justify-between gap-4 text-base">
          <span class="truncate">{{ d.account }}</span>
          <span class="whitespace-nowrap font-medium">
            {{ fyo.format(d.total, 'Currency') }}
          </span>
        </div>
        <div
          class="bar mt-1.5"
          :style="{
            width: `${Math.max((d.total / expenses[0].total) * 100, 1)}%`,
            animationDelay: `${i * 60}ms`,
          }"
        />
      </li>
    </ul>

    <!-- Empty Message -->
    <div
      v-if="expenses.length === 0"
      class="flex-1 w-full h-full flex-center my-20"
    >
      <span class="text-base text-gray-600 dark:text-gray-500">
        {{ t`No expenses in this period` }}
      </span>
    </div>
  </div>
</template>

<script lang="ts">
import { fyo } from 'src/initFyo';
import { getDatesAndPeriodList } from 'src/utils/misc';
import { defineComponent } from 'vue';
import DashboardChartBase from './BaseDashboardChart.vue';
import PeriodSelector from './PeriodSelector.vue';
import SectionHeader from './SectionHeader.vue';

// Linting broken in this file cause of `extends: ...`
/*
  eslint-disable @typescript-eslint/no-unsafe-argument,
  @typescript-eslint/no-unsafe-return,
  @typescript-eslint/restrict-plus-operands
*/
export default defineComponent({
  name: 'Expenses',
  components: {
    PeriodSelector,
    SectionHeader,
  },
  extends: DashboardChartBase,
  props: {
    darkMode: { type: Boolean, default: false },
  },
  data: () => ({
    expenses: [] as { account: string; total: number }[],
  }),
  computed: {
    hasData(): boolean {
      return this.expenses.length > 0;
    },
  },
  activated() {
    this.setData();
  },
  methods: {
    async setData() {
      const { fromDate, toDate } = getDatesAndPeriodList(this.period);
      const topExpenses = await fyo.db.getTopExpenses(
        fromDate.toISODate(),
        toDate.toISODate()
      );
      this.expenses = topExpenses.filter(({ total }) => total > 0);
    },
  },
});
</script>
<style scoped>
.bar {
  height: 6px;
  border-radius: 3px;
  background: var(--money-out);
  transform-origin: left;
  animation: grow 500ms var(--ease) backwards;
}
[dir='rtl'] .bar {
  transform-origin: right;
}
@keyframes grow {
  from {
    transform: scaleX(0);
  }
}
</style>
