<template>
  <div class="flex-col justify-between w-full p-4">
    <!-- Title and Period Selector -->
    <SectionHeader>
      <template #title>{{ title }}</template>
      <template #action>
        <PeriodSelector :value="period" @change="(value) => (period = value)" />
      </template>
    </SectionHeader>

    <!-- Widget Body -->
    <div class="mt-3">
      <!-- Paid & Unpaid Amounts -->
      <div class="flex justify-between">
        <!-- Paid -->
        <div
          class="text-base font-semibold dark:text-gray-25"
          :class="{
            'text-muted': !count,
            'cursor-pointer': paidCount > 0,
          }"
          :title="paidCount > 0 ? t`View Paid Invoices` : ''"
          @click="() => routeToInvoices('paid')"
        >
          {{ fyo.format(paid, 'Currency') }}
          <span class="font-normal text-muted">{{ t`Paid` }}</span>
        </div>

        <!-- Unpaid -->
        <div
          class="text-base font-semibold dark:text-gray-25"
          :class="{
            'text-muted': !count,
            'cursor-pointer': unpaidCount > 0,
          }"
          :title="unpaidCount > 0 ? t`View Unpaid Invoices` : ''"
          @click="() => routeToInvoices('unpaid')"
        >
          {{ fyo.format(unpaid, 'Currency') }}
          <span class="font-normal text-muted">{{ t`Unpaid` }}</span>
        </div>
      </div>

      <!-- Widget Bar -->
      <div
        class="mt-2 relative rounded-full overflow-hidden"
        @mouseenter="show = true"
        @mouseleave="show = false"
      >
        <div class="w-full h-2" style="background: var(--line)"></div>
        <div
          class="paid-bar absolute inset-0 h-2"
          :style="{ width: `${hasData ? barWidth : 0}%`, background: colors }"
        ></div>
      </div>
    </div>

    <!-- Bills to act on, most late first -->
    <ul v-if="openBills.length" class="mt-3">
      <li
        v-for="bill of openBills.slice(0, 4)"
        :key="bill.name"
        class="border-t border-line"
      >
        <button
          class="
            row-line
            w-full
            flex
            items-center
            gap-3
            h-10
            px-3
            text-base text-start
            dark:text-gray-25
          "
          :title="bill.name"
          @click="openBill(bill.name)"
        >
          <span class="truncate">{{ bill.party }}</span>
          <span
            v-if="bill.daysLate"
            class="text-sm text-attention whitespace-nowrap"
          >
            {{ getLateText(bill.daysLate) }}
          </span>
          <span class="ms-auto font-medium whitespace-nowrap">
            {{ fyo.format(bill.amount, 'Currency') }}
          </span>
        </button>
      </li>
    </ul>
    <button
      v-if="openBills.length > 4"
      class="link text-sm mt-2 ms-3"
      @click="() => routeToInvoices('unpaid')"
    >
      {{ t`See all ${openBills.length} unpaid bills` }}
    </button>
    <p v-else-if="!openBills.length" class="mt-3 text-base text-muted">
      {{ emptyMessage }}
    </p>
    <MouseFollower
      v-if="hasData"
      :offset="15"
      :show="show"
      placement="top"
      class="
        text-sm
        shadow-md
        px-2
        py-1
        bg-white
        dark:bg-gray-900
        text-gray-900
        dark:text-white
        border-s-4
      "
      :style="{ borderColor: colors }"
    >
      <div class="flex justify-between gap-4">
        <p>{{ t`Paid` }}</p>
        <p class="font-semibold">{{ paidCount ?? 0 }}</p>
      </div>
      <div v-if="unpaidCount > 0" class="flex justify-between gap-4">
        <p>{{ t`Unpaid` }}</p>
        <p class="font-semibold">{{ unpaidCount ?? 0 }}</p>
      </div>
    </MouseFollower>
  </div>
</template>
<script lang="ts">
import { t } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import MouseFollower from 'src/components/MouseFollower.vue';
import { fyo } from 'src/initFyo';
import { getLateText, getOpenBills, OpenBill } from 'src/utils/openBills';
import { getDatesAndPeriodList } from 'src/utils/misc';
import { PeriodKey } from 'src/utils/types';
import { getFormRoute, routeTo } from 'src/utils/ui';
import { safeParseFloat } from 'utils/index';
import { PropType, defineComponent } from 'vue';
import BaseDashboardChart from './BaseDashboardChart.vue';
import PeriodSelector from './PeriodSelector.vue';
import SectionHeader from './SectionHeader.vue';

// Linting broken in this file cause of `extends: ...`
/* 
  eslint-disable @typescript-eslint/no-unsafe-argument, 
  @typescript-eslint/restrict-template-expressions,
  @typescript-eslint/no-unsafe-return
*/
export default defineComponent({
  name: 'UnpaidInvoices',
  components: {
    PeriodSelector,
    SectionHeader,
    MouseFollower,
  },
  extends: BaseDashboardChart,
  props: {
    schemaName: { type: String as PropType<string>, required: true },
    darkMode: { type: Boolean, default: false },
  },
  data() {
    return {
      show: false,
      total: 0,
      unpaid: 0,
      hasData: false,
      paid: 0,
      count: 0,
      unpaidCount: 0,
      paidCount: 0,
      barWidth: 40,
      period: 'This Year',
      openBills: [],
    } as {
      openBills: OpenBill[];
      show: boolean;
      period: PeriodKey;
      total: number;
      unpaid: number;
      hasData: boolean;
      paid: number;
      count: number;
      unpaidCount: number;
      paidCount: number;
      barWidth: number;
    };
  },
  computed: {
    isSales(): boolean {
      return this.schemaName === ModelNameEnum.SalesInvoice;
    },
    title(): string {
      return this.isSales ? t`Your sales bills` : t`Your purchase bills`;
    },
    emptyMessage(): string {
      if (!this.count) {
        return this.isSales
          ? t`Bills you make will show here.`
          : t`Bills from suppliers will show here.`;
      }
      return this.isSales
        ? t`Every customer has paid.`
        : t`Every supplier has been paid.`;
    },
    colors(): string {
      return this.isSales ? 'var(--money-in)' : 'var(--money-out)';
    },
  },
  async activated() {
    await this.setData();
    this.openBills = await getOpenBills(
      this.schemaName as 'SalesInvoice' | 'PurchaseInvoice'
    );
  },
  methods: {
    getLateText,
    async openBill(name: string) {
      await routeTo(getFormRoute(this.schemaName, name));
    },
    async routeToInvoices(type: 'paid' | 'unpaid') {
      if (type === 'paid' && !this.paidCount) {
        return;
      }

      if (type === 'unpaid' && !this.unpaidCount) {
        return;
      }

      const zero = this.fyo.pesa(0).store;
      const filters = { outstandingAmount: ['=', zero] };
      const schemaLabel = fyo.schemaMap[this.schemaName]?.label ?? '';
      let label = t`Paid ${schemaLabel}`;
      if (type === 'unpaid') {
        filters.outstandingAmount[0] = '!=';
        label = t`Unpaid ${schemaLabel}`;
      }

      const path = `/list/${this.schemaName}/${label}`;
      const query = { filters: JSON.stringify(filters) };
      await routeTo({ path, query });
    },
    async setData() {
      const { fromDate, toDate } = getDatesAndPeriodList(this.period);

      const { total, outstanding } = await fyo.db.getTotalOutstanding(
        this.schemaName,
        fromDate.toISODate(),
        toDate.toISODate()
      );

      const { countTotal, countOutstanding } = await this.getCounts(
        this.schemaName,
        fromDate,
        toDate
      );

      this.total = total ?? 0;
      this.unpaid = outstanding ?? 0;
      this.paid = total - outstanding;
      this.hasData = countTotal > 0;
      this.count = countTotal;
      this.paidCount = countTotal - countOutstanding;
      this.unpaidCount = countOutstanding;
      this.barWidth = (this.paid / (this.total || 1)) * 100;
    },

    async getCounts(schemaName: string, fromDate: DateTime, toDate: DateTime) {
      const outstandingAmounts = await fyo.db.getAllRaw(schemaName, {
        fields: ['outstandingAmount'],
        filters: {
          cancelled: false,
          submitted: true,
          date: ['<=', toDate.toISODate(), '>=', fromDate.toISODate()],
        },
      });

      const isOutstanding = outstandingAmounts.map((o) =>
        safeParseFloat(o.outstandingAmount)
      );

      return {
        countTotal: isOutstanding.length,
        countOutstanding: isOutstanding.filter((o) => o > 0).length,
      };
    },
  },
});
</script>
<style scoped>
.paid-bar {
  transform-origin: left;
  animation: grow 600ms var(--ease) backwards;
}
[dir='rtl'] .paid-bar {
  transform-origin: right;
}
@keyframes grow {
  from {
    transform: scaleX(0);
  }
}
</style>
