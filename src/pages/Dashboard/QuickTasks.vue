<template>
  <section v-if="tasks.length" class="px-6 py-4">
    <h2 class="text-lg font-semibold dark:text-gray-25">
      {{ t`What do you want to do?` }}
    </h2>
    <div class="mt-3 grid grid-cols-3 gap-3 rise">
      <button
        v-for="task in tasks"
        :key="task.id"
        class="task"
        :data-testid="`task-${task.id}`"
        @click="task.action"
      >
        <svg
          viewBox="0 0 40 40"
          class="flex-shrink-0 w-10 h-10"
          fill="none"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            v-for="(d, i) in task.lines"
            :key="d"
            :d="d"
            pathLength="1"
            class="draw"
            :stroke="
              i === task.lines.length - 1 ? 'var(--mark)' : 'var(--accent)'
            "
            :stroke-width="i === task.lines.length - 1 ? 3 : 2"
            :style="{ animationDelay: `${i * 90}ms` }"
          />
        </svg>
        <span class="min-w-0">
          <span class="block text-lg font-semibold dark:text-gray-25">
            {{ task.label }}
          </span>
          <span class="block text-sm text-muted">{{ task.explanation }}</span>
        </span>
        <span v-if="task.key" class="key-hint ms-auto self-start">
          {{ task.key }}
        </span>
      </button>
    </div>
  </section>
</template>
<script lang="ts">
import { t } from 'fyo';
import { ModelNameEnum } from 'models/types';
import { fyo } from 'src/initFyo';
import { can } from 'src/utils/session';
import { voucherShortcuts } from 'src/utils/shortcutRegistry';
import { getFormRoute, routeTo } from 'src/utils/ui';
import { defineComponent } from 'vue';

type Task = {
  id: string;
  label: string;
  explanation: string;
  key?: string;
  /** Drawn in order; the last line is the marigold one */
  lines: string[];
  action: () => unknown;
};

async function openNew(schemaName: string, data: Record<string, string> = {}) {
  const doc = fyo.doc.getNewDoc(schemaName, data);
  await routeTo(getFormRoute(schemaName, doc.name!));
}

function getVoucherTask(
  id: string,
  text: Pick<Task, 'label' | 'explanation' | 'lines'>
): Task[] {
  const voucher = voucherShortcuts.find((v) => v.id === id);
  if (!voucher || !can('create', voucher.schemaName)) {
    return [];
  }

  return [
    {
      id,
      key: voucher.code,
      action: () => openNew(voucher.schemaName, voucher.initData),
      ...text,
    },
  ];
}

const WALLET = 'M7 14 H33 V33 H7 Z M33 21 H27 A3 3 0 0 0 27 27 H33';

export default defineComponent({
  name: 'QuickTasks',
  computed: {
    tasks(): Task[] {
      const tasks = [
        ...getVoucherTask('sales', {
          label: t`Make a bill`,
          explanation: t`For something you sold`,
          lines: [
            'M10 5 H30 V35 L25 31 L20 35 L15 31 L10 35 Z',
            'M15 12 H25',
            'M15 18 H25',
            'M20 25 H25',
          ],
        }),
        ...getVoucherTask('receipt', {
          label: t`Money received`,
          explanation: t`A customer paid you`,
          lines: [WALLET, 'M20 3 V21 M15 16 L20 21 L25 16'],
        }),
        ...getVoucherTask('purchase', {
          label: t`Enter a purchase`,
          explanation: t`For something you bought`,
          lines: [
            'M9 14 H31 L33 35 H7 Z',
            'M14 14 V11 A6 6 0 0 1 26 11 V14',
            'M15 25 L19 29 L26 21',
          ],
        }),
        ...getVoucherTask('payment', {
          label: t`Money paid`,
          explanation: t`You paid a supplier`,
          lines: [WALLET, 'M20 21 V3 M15 8 L20 3 L25 8'],
        }),
      ];

      if (can('create', ModelNameEnum.Party)) {
        tasks.push({
          id: 'party',
          label: t`Add a customer`,
          explanation: t`Name, phone number and GSTIN`,
          lines: [
            'M16 19 A6.5 6.5 0 1 0 16 6 A6.5 6.5 0 1 0 16 19',
            'M4 34 C4 20 28 20 28 34',
            'M32 13 V23 M27 18 H37',
          ],
          action: () => openNew(ModelNameEnum.Party, { role: 'Customer' }),
        });
      }

      if (can('reports')) {
        tasks.push({
          id: 'owed',
          label: t`See who owes you`,
          explanation: t`And for how many days`,
          lines: [
            'M20 35 A15 15 0 1 0 20 5 A15 15 0 1 0 20 35',
            'M20 11 V20 L26 24',
          ],
          action: () => routeTo('/report/OutstandingReceivables'),
        });
      }

      return tasks;
    },
  },
});
</script>
<style scoped>
.task {
  display: flex;
  align-items: center;
  gap: 0.875rem;
  padding: 0.875rem 1rem;
  text-align: start;
  border: 1px solid var(--line);
  border-radius: 14px;
  transition: border-color 150ms ease-out, transform 150ms ease-out,
    box-shadow 150ms ease-out;
}
.task:hover,
.task:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
  transform: translateY(-2px);
}
.task:active {
  transform: scale(0.985);
}
/* The picture draws itself again under the pointer */
.task:hover .draw,
.task:focus-visible .draw {
  animation-name: redraw;
}
@keyframes redraw {
  from {
    stroke-dashoffset: 1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
</style>
