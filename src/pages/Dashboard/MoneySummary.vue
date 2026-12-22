<template>
  <section class="px-6 pt-6 pb-2" data-testid="money-summary">
    <p v-if="loaded" class="summary font-semibold dark:text-gray-25">
      <span v-if="isEmpty">
        {{ t`Your books are ready. Start with your first bill.` }}
      </span>
      <template v-else>
        <span v-for="line of lines" :key="line.before" class="block">
          <!-- Spans, as text next to a line break would gain a space -->
          <span>{{ line.before }}</span>
          <button
            v-if="line.amount !== undefined"
            class="amount"
            @click="line.action"
          >
            <MoneyFigure :value="line.amount" />
          </button>
          <span>{{ line.after }}</span>
        </span>
      </template>
    </p>
    <p v-if="loaded && receivable.late" class="mt-3 text-lg text-attention">
      {{
        receivable.late === 1
          ? t`1 customer bill is past its due date.`
          : t`${receivable.late} customer bills are past their due date.`
      }}
      <button class="link ms-1" @click="routeTo('/report/OverdueBills')">
        {{ t`See late bills` }}
      </button>
    </p>
  </section>
</template>
<script lang="ts">
import { t } from 'fyo';
import MoneyFigure from 'src/components/MoneyFigure.vue';
import { fyo } from 'src/initFyo';
import { getMoneyInHand, getOpenBills, OpenBill } from 'src/utils/openBills';
import { routeTo } from 'src/utils/ui';
import { defineComponent } from 'vue';

/** Splits a translated sentence at its amount, wherever the language puts it */
const AMOUNT = '\u0000';
function getLine(sentence: string, amount: number, action: () => unknown) {
  const [before, after] = sentence.split(AMOUNT);
  return { before, after, amount, action };
}

type Line = Partial<ReturnType<typeof getLine>> & { before: string };
type Due = { total: number; count: number; late: number };

export default defineComponent({
  name: 'MoneySummary',
  components: { MoneyFigure },
  data() {
    return {
      loaded: false,
      isEmpty: false,
      inHand: 0,
      receivable: { total: 0, count: 0, late: 0 } as Due,
      payable: { total: 0, count: 0, late: 0 } as Due,
    };
  },
  computed: {
    lines(): Line[] {
      return [
        getLine(t`You have ${AMOUNT} in cash and bank.`, this.inHand, () =>
          routeTo('/report/CashFlow')
        ),
        this.receivable.count
          ? getLine(
              t`Customers owe you ${AMOUNT}.`,
              this.receivable.total,
              () => this.openBills('SalesInvoice')
            )
          : { before: t`No customer owes you money.` },
        this.payable.count
          ? getLine(t`You owe suppliers ${AMOUNT}.`, this.payable.total, () =>
              this.openBills('PurchaseInvoice')
            )
          : { before: t`You owe suppliers nothing.` },
      ];
    },
  },
  async activated() {
    const [inHand, receivable, payable, entries] = await Promise.all([
      getMoneyInHand(),
      getOpenBills('SalesInvoice'),
      getOpenBills('PurchaseInvoice'),
      fyo.db.count('AccountingLedgerEntry'),
    ]);
    this.inHand = inHand;
    this.receivable = this.getDue(receivable);
    this.payable = this.getDue(payable);
    this.isEmpty = entries === 0;
    this.loaded = true;
  },
  methods: {
    routeTo,
    getDue(bills: OpenBill[]): Due {
      return {
        total: bills.reduce((sum, { amount }) => sum.add(amount), fyo.pesa(0))
          .float,
        count: bills.length,
        late: bills.filter(({ daysLate }) => daysLate > 0).length,
      };
    },
    async openBills(schemaName: string) {
      const label = fyo.schemaMap[schemaName]?.label ?? '';
      const filters = { outstandingAmount: ['!=', fyo.pesa(0).store] };
      await routeTo({
        path: `/list/${schemaName}/${t`Unpaid ${label}`}`,
        query: { filters: JSON.stringify(filters) },
      });
    },
  },
});
</script>
<style scoped>
.summary {
  font-size: var(--fs-3xl);
  line-height: 1.4;
  letter-spacing: -0.015em;
}
.amount {
  color: var(--accent);
  font-weight: inherit;
  border-bottom: 2px solid var(--mark);
  line-height: 1.15;
  transition: border-color 150ms ease-out;
}
.amount:hover,
.amount:focus-visible {
  border-color: var(--accent);
  outline: none;
}
</style>
