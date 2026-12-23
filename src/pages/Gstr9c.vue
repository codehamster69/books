<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`GSTR-9C Reconciliation`">
      <Button :disabled="busy || !data" @click="save">{{ t`Save` }}</Button>
      <Button type="primary" :disabled="busy || !data" @click="exportJson">
        {{ t`Export JSON` }}
      </Button>
    </PageHeader>
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-5xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5 text-sm space-y-3">
          <div class="flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1">
              {{ t`Financial Year` }}
              <select
                :value="year"
                :class="inputClass"
                @change="changeYear($event)"
              >
                <option v-for="y in years" :key="y" :value="y">
                  {{ yearLabel(y) }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Name of the Act you are audited under, if any` }}
              <input
                v-model="inputs.actName"
                type="text"
                maxlength="30"
                :class="[inputClass, 'w-80']"
              />
            </label>
          </div>
          <p>
            {{
              t`GSTR-9C compares your yearly accounts with your annual return (GSTR-9). Compare every figure here with your audited accounts before you file: Ledra only knows what is in your books.`
            }}
          </p>
          <p v-if="data" class="font-semibold">{{ filingNote }}</p>
          <p class="text-gray-600 dark:text-gray-400">
            {{
              t`A grey figure in an empty box is what Ledra worked out. Type over it only if your own figure is different.`
            }}
          </p>
          <p v-if="year > 2025">
            {{
              t`The portal's offline tool (version 2.9) covers years up to 2025-26. Check for a newer form before filing this year.`
            }}
          </p>
          <p
            v-for="error in errors"
            :key="error"
            class="text-red-600 dark:text-red-400"
            role="alert"
          >
            {{ error }}
          </p>
          <ul v-if="data?.books.warnings.length" class="list-disc ps-5">
            <li v-for="warning in data.books.warnings" :key="warning">
              {{ warning }}
            </li>
          </ul>
        </section>

        <section v-if="data" class="py-5 text-sm">
          <h2 class="font-semibold">
            {{ t`Income accounts counted in 5A` }}
          </h2>
          <p class="text-gray-600 dark:text-gray-400">
            {{
              t`Untick income that is not turnover, such as interest on deposits.`
            }}
          </p>
          <label
            v-for="a in data.books.incomeAccounts"
            :key="a.account"
            class="mt-2 flex items-center gap-2"
          >
            <input
              type="checkbox"
              :checked="!inputs.accountsLeftOut.includes(a.account)"
              @change="toggleAccount(a.account)"
            />
            <span class="flex-1">{{ a.account }}</span>
            <span class="tabular-nums">{{ money(a.amount) }}</span>
          </label>
          <p v-if="!data.books.incomeAccounts.length" class="mt-2">
            {{ t`No income is booked in this year.` }}
          </p>
        </section>

        <section v-for="section in sections" :key="section.title" class="py-5">
          <h2 class="text-sm font-semibold">{{ section.title }}</h2>
          <p
            v-if="section.note"
            class="text-sm text-gray-600 dark:text-gray-400"
          >
            {{ section.note }}
          </p>
          <div class="mt-3 overflow-x-auto rounded-md border border-line">
            <table class="w-full text-sm">
              <thead v-if="section.columns" class="border-b border-line">
                <tr>
                  <th class="px-3 py-2" colspan="2"></th>
                  <th
                    v-for="column in section.columns"
                    :key="column"
                    scope="col"
                    class="px-3 py-2 text-end"
                  >
                    {{ column }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y dark:divide-gray-800">
                <tr v-for="row in section.rows" :key="row.code">
                  <td class="px-3 py-1 w-14">{{ row.code }}</td>
                  <td class="px-3 py-1">{{ row.label }}</td>
                  <td
                    v-for="(cell, i) in row.cells"
                    :key="i"
                    class="px-3 py-1 text-end tabular-nums whitespace-nowrap"
                  >
                    <input
                      v-if="cell.key"
                      v-model="inputs.amounts[cell.key]"
                      type="text"
                      inputmode="decimal"
                      :placeholder="cell.computed"
                      :aria-label="`${row.code} ${row.label}`"
                      :class="[inputClass, 'w-32 text-end']"
                    />
                    <span v-else>{{ cell.text }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="section.message" class="mt-2 text-sm font-semibold">
            {{ section.message }}
          </p>
          <label v-if="section.reason" class="mt-3 flex flex-col gap-1 text-sm">
            {{ t`Table ${section.reason}: reasons, one on each line` }}
            <textarea
              v-model="inputs.reasons[section.reason]"
              rows="3"
              class="field-box px-3 py-2 bg-transparent dark:text-gray-100"
            ></textarea>
          </label>
        </section>

        <section v-if="data && otherAccounts.length" class="py-5 text-sm">
          <h2 class="font-semibold">
            {{ t`Where each purchase account goes in Table 14` }}
          </h2>
          <label
            v-for="a in otherAccounts"
            :key="a.account"
            class="mt-2 flex items-center gap-2"
          >
            <span class="flex-1">{{ a.account }}</span>
            <select
              :value="inputs.expenseHeads[a.account] || a.guess"
              :class="inputClass"
              @change="setHead(a.account, $event)"
            >
              <option
                v-for="code in expenseHeadCodes"
                :key="code"
                :value="code"
              >
                {{ expenseLabels[code] }}
              </option>
            </select>
          </label>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from 'fyo';
import { DateTime } from 'luxon';
import { ModelNameEnum } from 'models/types';
import { saveExportData } from 'reports/commonExporter';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import { getSavePath } from 'src/utils/ui';
import { computed, onActivated, reactive, ref, shallowRef } from 'vue';
import {
  adjustments,
  buildGstr9cJson,
  computeGstr9c,
  emptyInputs,
  expenseHeadCodes,
  ExpenseHead,
  extraHeads,
  Gstr9cBooks,
  getGstr9cBooks,
  getInputErrors,
  Head,
  heads,
  loadGstr9cInputs,
  OTHER_RATES,
  partVRows,
  payableRates,
  ReasonTable,
  saveGstr9cInputs,
  table16Heads,
  Taxes,
} from '../../reports/GoodsAndServiceTax/gstr9c';

interface Cell {
  text?: string;
  /** Row key of a box the user can type in */
  key?: string;
  computed?: string;
}
interface Row {
  code: string;
  label: string;
  cells: Cell[];
}
interface Section {
  title: string;
  rows: Row[];
  columns?: string[];
  note?: string;
  message?: string;
  reason?: ReasonTable;
}

const inputClass = 'h-8 field-box px-3 bg-transparent dark:text-gray-100';

const today = DateTime.local();
const currentYear = today.month >= 4 ? today.year : today.year - 1;
const years = [currentYear, currentYear - 1, currentYear - 2];

// The return usually filed is for the year that ended last.
const year = ref(currentYear - 1);
const inputs = reactive(emptyInputs());
const books = shallowRef<Gstr9cBooks>();
const busy = ref(false);
const loadError = ref('');
let savedState = JSON.stringify(emptyInputs());

const data = computed(() =>
  books.value
    ? { books: books.value, ...computeGstr9c(books.value, inputs) }
    : undefined
);
const errors = computed(() =>
  [loadError.value, ...getInputErrors(inputs)].filter(Boolean)
);
const otherAccounts = computed(() =>
  (books.value?.expenses ?? []).filter((e) => !e.imported)
);

const yearLabel = (y: number) => `${y}-${String(y + 1).slice(2)}`;
const money = (value: number) => fyo.format(fyo.pesa(value), 'Currency');

const filingNote = computed(() => {
  const turnover = money(data.value!.table5['5Q']);
  return data.value!.mustFile
    ? t`Turnover in this year's books is ${turnover}, which is above ₹5 crore, so GSTR-9C has to be filed.`
    : t`Turnover in this year's books is ${turnover}. GSTR-9C has to be filed only above ₹5 crore, counting every GSTIN under your PAN.`;
});

const expenseLabels: Record<ExpenseHead, string> = {
  PURCHS: t`Purchases`,
  FRTCAR: t`Freight / Carriage`,
  POFUEL: t`Power and Fuel`,
  IMPGDS: t`Imported goods (including from SEZs)`,
  RNTEXP: t`Rent and Insurance`,
  GDSLST: t`Goods lost, stolen, destroyed, written off, gifted or given as samples`,
  RYLTES: t`Royalties`,
  EMPCST: t`Employees' Cost`,
  CONCHR: t`Conveyance charges`,
  BNKCHR: t`Bank Charges`,
  ENTCHR: t`Entertainment charges`,
  STNEXP: t`Stationery Expenses (including postage)`,
  RPRMNT: t`Repair and Maintenance`,
  OTRMIS: t`Other Miscellaneous expenses`,
  CAPGDS: t`Capital goods`,
  ANEXP1: t`Any other expense 1`,
  ANEXP2: t`Any other expense 2`,
};

const headLabels: Record<Head, string> = {
  cgst: t`Central Tax`,
  sgst: t`State Tax`,
  igst: t`Integrated Tax`,
  cess: t`Cess`,
};
const taxColumns = heads.map((head) => headLabels[head]);
const valueColumns = [t`Taxable Value`, ...taxColumns];

const extraLabels: Record<string, string> = {
  oth_ecom: t`Tax payable by an e-commerce operator under section 9(5)`,
  inter: t`Interest`,
  late_fee: t`Late Fee`,
  pen: t`Penalty`,
  oth: t`Others`,
  INP: t`Input Tax Credit`,
  INT: t`Interest`,
  LAT: t`Late Fee`,
  PEN: t`Penalty`,
  ANO: t`Other amounts paid for supplies not in GSTR-9`,
  ERP: t`Erroneous refund to be paid back`,
  OUD: t`Outstanding demands to be settled`,
  OTH: t`Other`,
};
const extraCodes: Record<string, string> = {
  oth_ecom: 'K-2',
  inter: 'L',
  late_fee: 'M',
  pen: 'N',
  oth: 'O',
};

const rateLabel = (code: string) => {
  if (code === OTHER_RATES) return t`Other rates`;
  const rate = code.replace('RC', '');
  return code.endsWith('RC') ? t`${rate}% (reverse charge)` : t`${rate}%`;
};

const text = (value: number): Cell => ({ text: money(value) });
const box = (key: string, computedValue?: number): Cell => ({
  key,
  computed: computedValue === undefined ? '' : String(computedValue),
});
const line = (code: string, label: string, ...cells: Cell[]): Row => ({
  code,
  label,
  cells,
});
const taxCells = (values: Taxes) => heads.map((head) => text(values[head]));
const boxes = (prefix: string, withValue = true) => [
  ...(withValue ? [box(`${prefix}.val`)] : [{ text: '' }]),
  ...heads.map((head) => box(`${prefix}.${head}`)),
];

const sections = computed((): Section[] => {
  const d = data.value;
  if (!d) return [];
  const { computed: auto, table5, table7, table9, table12, table14 } = d;
  const own = (key: string) => box(key, auto[key]);

  const adjustmentLabels: Record<string, string> = {
    '5B': t`Unbilled revenue at the beginning of the year (add)`,
    '5C': t`Unadjusted advances at the end of the year (add)`,
    '5D': t`Deemed supply under Schedule I (add)`,
    '5E': t`Credit notes issued after the year but shown in GSTR-9 (less)`,
    '5F': t`Trade discounts in the accounts that GST does not allow (add)`,
    '5H': t`Unbilled revenue at the end of the year (less)`,
    '5I': t`Unadjusted advances at the beginning of the year (less)`,
    '5J': t`Credit notes in the accounts that GST does not allow (add)`,
    '5K': t`Goods supplied by SEZ units to other units in India (less)`,
    '5L': t`Turnover of the period under the composition scheme (less)`,
    '5M': t`Value changes under section 15 and its rules`,
    '5N': t`Foreign exchange differences`,
    '5O': t`Any other reason`,
  };

  const moreInAccounts = (accounts: number, returned: number) => {
    const amount = money(Math.abs(accounts - returned));
    if (accounts === returned) return t`Both sides match.`;
    return accounts > returned
      ? t`Your accounts show ${amount} more than GSTR-9. Write why.`
      : t`GSTR-9 shows ${amount} more than your accounts. Write why.`;
  };

  const difference = heads.reduce(
    (sum, head) => sum + Math.abs(table9.difference[head]),
    0
  );

  return [
    {
      title: t`Table 5: Turnover in the accounts and in GSTR-9`,
      rows: [
        line('5A', t`Turnover as per the audited accounts`, own('5A')),
        ...adjustments
          .filter(([code]) => code !== '5G')
          .map(([code]) => line(code, adjustmentLabels[code], box(code))),
        line('5P', t`Turnover after these changes`, text(table5['5P'])),
        line('5Q', t`Turnover as per GSTR-9`, own('5Q')),
        line('5R', t`Difference (Q - P)`, text(table5['5R'])),
      ],
      message: moreInAccounts(table5['5P'], table5['5Q']),
      reason: '6',
    },
    {
      title: t`Table 7: Taxable turnover`,
      rows: [
        line('7A', t`Turnover from 5P`, text(table7['7A'])),
        line('7B', t`Exempt, nil rated, non-GST and no-supply`, own('7B')),
        line('7C', t`Exports and SEZ supplies without tax`, own('7C')),
        line('7D', t`Sales on which the buyer pays the tax`, own('7D')),
        line(
          '7D1',
          t`Sales on which an e-commerce operator pays the tax`,
          box('7D1', 0)
        ),
        line(
          '7E',
          t`Taxable turnover (A - B - C - D - D1)`,
          text(table7['7E'])
        ),
        line('7F', t`Taxable turnover as per GSTR-9`, own('7F')),
        line('7G', t`Difference (F - E)`, text(table7['7G'])),
      ],
      message: moreInAccounts(table7['7E'], table7['7F']),
      reason: '8',
    },
    {
      title: t`Table 9: Tax by rate`,
      columns: valueColumns,
      rows: [
        ...table9.rates.map((r) =>
          line('9', rateLabel(r.code), text(r.val), ...taxCells(r))
        ),
        ...extraHeads.map((code) =>
          line(
            `9${extraCodes[code]}`,
            extraLabels[code],
            ...boxes(`9.${code}`, false)
          )
        ),
        line(
          '9P',
          t`Total to be paid`,
          { text: '' },
          ...taxCells(table9.payable)
        ),
        line(
          '',
          t`Interest, late fee, penalty and other amounts in Table 9 of GSTR-9, and the extra tax from its Tables 10 and 11`,
          ...boxes('9Q.more', false)
        ),
        line(
          '9Q',
          t`Total payable as per GSTR-9`,
          { text: '' },
          ...heads.map((head) => own(`9Q.${head}`))
        ),
        line(
          '9R',
          t`Difference (Q - P)`,
          { text: '' },
          ...taxCells(table9.difference)
        ),
      ].map((r, i) => ({ ...r, code: r.code === '9' ? `9.${i + 1}` : r.code })),
      message: difference
        ? t`The tax worked out here and in GSTR-9 differ. Write why.`
        : t`Both sides match.`,
      reason: '10',
    },
    {
      title: t`Table 11: Extra amount to be paid but not yet paid`,
      note: t`For the differences explained in Tables 6, 8 and 10.`,
      columns: valueColumns,
      rows: [
        ...payableRates.map((code) =>
          line('11', rateLabel(code), ...boxes(`11.${code}`))
        ),
        ...extraHeads.map((code) =>
          line('11', extraLabels[code], ...boxes(`11.${code}`, false))
        ),
      ].map((r, i) => ({ ...r, code: `11.${i + 1}` })),
    },
    {
      title: t`Table 12: Input tax credit`,
      note: t`12A is the GST booked by your purchase bills, less returns. Change it if you adjusted credit by journal entry. 12E is the net credit in GSTR-9.`,
      rows: [
        line('12A', t`Credit as per the audited accounts`, own('12A')),
        line(
          '12B',
          t`Credit booked in earlier years, claimed this year`,
          box('12B')
        ),
        line(
          '12C',
          t`Credit booked this year, to be claimed later`,
          box('12C')
        ),
        line(
          '12D',
          t`Credit as per accounts (A + B - C)`,
          text(table12['12D'])
        ),
        line('12E', t`Credit claimed in GSTR-9`, own('12E')),
        line('12F', t`Difference (E - D)`, text(table12['12F'])),
      ],
      message: moreInAccounts(table12['12D'], table12['12E']),
      reason: '13',
    },
    {
      title: t`Table 14: Credit by kind of expense`,
      note: t`From your purchase bills only. Expenses entered without a bill, such as salaries paid by journal entry, are not in the values.`,
      columns: [t`Value`, t`Total ITC`, t`Eligible ITC claimed`],
      rows: [
        ...table14.rows.map((r) =>
          line(
            '14',
            expenseLabels[r.code],
            text(r.val),
            text(r.itcAmount),
            text(r.itcEligible)
          )
        ),
        line(
          '14R',
          t`Total eligible credit`,
          { text: '' },
          { text: '' },
          text(table14['14R'])
        ),
        line(
          '14S',
          t`Credit claimed in GSTR-9`,
          { text: '' },
          { text: '' },
          own('14S')
        ),
        line(
          '14T',
          t`Difference (S - R)`,
          { text: '' },
          { text: '' },
          text(table14['14T'])
        ),
      ].map((r, i) => ({
        ...r,
        code: r.code === '14' ? `14.${i + 1}` : r.code,
      })),
      message: moreInAccounts(table14['14R'], table14['14S']),
      reason: '15',
    },
    {
      title: t`Table 16: Tax to be paid on the credit difference`,
      rows: table16Heads.map((head, i) =>
        line(
          `16${'ABCDEF'[i]}`,
          head === 'inter'
            ? t`Interest`
            : head === 'pen'
            ? t`Penalty`
            : headLabels[head],
          box(`16.${head}`)
        )
      ),
    },
    {
      title: t`Part V: Extra liability because of the differences`,
      columns: valueColumns,
      rows: partVRows.map((code, i) =>
        line(
          `V.${i + 1}`,
          extraLabels[code] ?? rateLabel(code),
          ...boxes(`V.${code}`, code !== 'oth_ecom')
        )
      ),
    },
    {
      title: t`Table 17: Late fee`,
      note: t`The portal's offline tool (version 2.9) does not have this table yet, so these figures are saved here but are not in the JSON file. Enter them on the portal if it asks.`,
      columns: [t`Central Tax`, t`State Tax`],
      rows: [
        line(
          '17A',
          t`Late fee payable`,
          box('17.payable.cgst'),
          box('17.payable.sgst')
        ),
        line('17B', t`Late fee paid`, box('17.paid.cgst'), box('17.paid.sgst')),
      ],
    },
  ];
});

async function load() {
  busy.value = true;
  loadError.value = '';
  try {
    books.value = await getGstr9cBooks(fyo, year.value);
  } catch (err) {
    books.value = undefined;
    loadError.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function loadInputs() {
  Object.assign(inputs, await loadGstr9cInputs(fyo, year.value));
  savedState = JSON.stringify(inputs);
}

async function save() {
  await saveGstr9cInputs(fyo, year.value, inputs);
  savedState = JSON.stringify(inputs);
  showToast({ type: 'success', message: t`Saved.` });
}

async function changeYear(event: Event) {
  // What was typed belongs to the year on screen: keep it before leaving.
  if (JSON.stringify(inputs) !== savedState) {
    await save();
  }
  year.value = Number((event.target as HTMLSelectElement).value);
  books.value = undefined;
  await loadInputs();
  await load();
}

function toggleAccount(account: string) {
  const left = inputs.accountsLeftOut;
  inputs.accountsLeftOut = left.includes(account)
    ? left.filter((a) => a !== account)
    : [...left, account];
}

function setHead(account: string, event: Event) {
  inputs.expenseHeads[account] = (event.target as HTMLSelectElement).value;
}

async function exportJson() {
  const gstin = (await fyo.getValue(
    ModelNameEnum.AccountingSettings,
    'gstin'
  )) as string | null;
  if (!gstin) {
    showToast({
      type: 'error',
      message: t`Please set GSTIN in General Settings.`,
    });
    return;
  }
  if (getInputErrors(inputs).length) {
    showToast({
      type: 'error',
      message: t`Correct the entries shown at the top first.`,
    });
    return;
  }
  await save();
  const { canceled, filePath } = await getSavePath(
    `GSTR9C_${gstin}_${year.value}`,
    'json'
  );
  if (canceled || !filePath) return;
  await saveExportData(buildGstr9cJson(data.value!, inputs, gstin), filePath);
}

let loadedOnce = false;
onActivated(async () => {
  if (!loadedOnce) {
    loadedOnce = true;
    await loadInputs();
  }
  // The books may have changed since the page was last open.
  await load();
});
</script>
