<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Invoice Management System (IMS)`" />
    <div class="overflow-auto custom-scroll custom-scroll-thumb1">
      <div class="max-w-6xl mx-auto px-6 pb-10 divide-y dark:divide-gray-800">
        <section class="py-5">
          <div class="flex flex-wrap items-center gap-3">
            <Button :disabled="busy" @click="pickFile">
              {{ t`Choose IMS JSON` }}
            </Button>
            <span v-if="fileName" class="break-all text-sm">
              {{ fileName }}
            </span>
          </div>
          <ul class="mt-3 list-disc ps-5 text-sm" :class="muted">
            <li>
              {{
                t`A record with no action counts as accepted when GSTR-2B is made.`
              }}
            </li>
            <li>
              {{
                t`Rejecting a credit note raises your supplier's tax liability, so check with them first.`
              }}
            </li>
            <li>
              {{
                t`If GSTR-2B for the month was already made, press "Compute GSTR-2B" on the portal after uploading your actions.`
              }}
            </li>
            <li>
              {{
                t`A credit note can usually be kept pending for one tax period only (a month, or a quarter if you file quarterly). The portal decides which records allow it.`
              }}
            </li>
            <li>
              {{
                t`Accepting with "Reduce ITC: Yes" and no amounts reduces your credit by the full tax of the document.`
              }}
            </li>
          </ul>
          <p v-if="errorMessage" class="mt-3 text-sm" :class="red" role="alert">
            {{ errorMessage }}
          </p>
        </section>

        <section v-if="file" class="py-5">
          <p class="text-sm">
            {{ t`GSTIN` }}:
            <span class="font-semibold">{{ file.gstin }}</span>
          </p>
          <p v-if="otherGstin" class="mt-2 text-sm" :class="red" role="alert">
            {{
              t`This file is for another GSTIN. Your company's GSTIN is ${otherGstin}.`
            }}
          </p>
          <p
            v-for="section in file.unknownSections"
            :key="section.name"
            class="mt-2 text-sm"
            :class="red"
          >
            {{
              t`${String(section.count)} records in the "${
                section.name
              }" section are not handled here. Act on them on the GST portal.`
            }}
          </p>
          <div class="mt-3 flex flex-wrap gap-3">
            <button
              v-for="status in [null, ...imsMatchStatuses]"
              :key="status ?? 'all'"
              class="btn border text-start text-sm px-3 py-2"
              :class="
                statusFilter === status
                  ? 'btn-primary is-active'
                  : 'border-line'
              "
              @click="statusFilter = status"
            >
              <div class="font-semibold">
                {{ status ? statusLabel(status) : t`All` }}
              </div>
              <div>{{ count(status) }}</div>
            </button>
          </div>
        </section>

        <section v-if="file" class="py-5">
          <div class="flex flex-wrap items-end gap-3 text-sm">
            <label class="flex flex-col gap-1">
              {{ t`Type` }}
              <select v-model="sectionFilter" :class="inputClass">
                <option value="">{{ t`All` }}</option>
                <option v-for="s in imsSections" :key="s" :value="s">
                  {{ sectionLabel(s) }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Action` }}
              <select v-model="actionFilter" :class="inputClass">
                <option value="">{{ t`All` }}</option>
                <option v-for="a in actions" :key="a" :value="a">
                  {{ actionLabel(a) }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Supplier, GSTIN or number` }}
              <input v-model="search" type="text" :class="inputClass" />
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Set all ${String(filtered.length)} listed to` }}
              <select :class="inputClass" @change="setListed">
                <option value="">{{ t`Choose` }}</option>
                <option v-for="a in actions" :key="a" :value="a">
                  {{ actionLabel(a) }}
                </option>
              </select>
            </label>
            <Button :disabled="busy" @click="acceptMatched">
              {{ t`Accept all that match` }}
            </Button>
            <Button type="primary" :disabled="!changed" @click="exportJson">
              {{ t`Export JSON for portal (${String(changed)})` }}
            </Button>
          </div>
          <p v-if="notice" class="mt-3 text-sm" role="status">{{ notice }}</p>

          <div class="mt-3 overflow-x-auto rounded-md border border-line">
            <table class="w-full text-sm">
              <thead class="border-b border-line">
                <tr>
                  <th scope="col" :class="th">{{ t`Supplier` }}</th>
                  <th scope="col" :class="th">{{ t`Document` }}</th>
                  <th scope="col" class="px-3 py-2 text-end">
                    {{ t`Tax` }}
                  </th>
                  <th scope="col" :class="th">{{ t`Books` }}</th>
                  <th scope="col" :class="th">{{ t`Suggestion` }}</th>
                  <th scope="col" :class="th">{{ t`Action` }}</th>
                </tr>
              </thead>
              <tbody class="divide-y dark:divide-gray-800">
                <tr v-for="r in shown" :key="r.id" class="align-top">
                  <td class="px-3 py-2">
                    {{ r.tradeName }}
                    <span class="block text-xs" :class="muted">
                      {{ r.gstin }}
                    </span>
                  </td>
                  <td class="px-3 py-2">
                    {{ r.number }}
                    <span class="block text-xs" :class="muted">
                      {{ sectionLabel(r.section) }} · {{ r.date }}
                    </span>
                    <span
                      v-if="r.originalNumber"
                      class="block text-xs"
                      :class="muted"
                    >
                      {{ t`Changes ${r.originalNumber}` }} ·
                      {{ r.originalDate }}
                    </span>
                  </td>
                  <td class="px-3 py-2 text-end tabular-nums">
                    {{ money(tax(r)) }}
                    <span class="block text-xs" :class="muted">
                      {{ t`on ${money(r.taxable)}` }}
                    </span>
                  </td>
                  <td class="px-3 py-2">
                    {{ statusLabel(match(r).status) }}
                    <a
                      v-if="match(r).book"
                      class="block cursor-pointer underline"
                      @click="openInvoice(match(r).book!.name)"
                    >
                      {{ match(r).book!.name }}
                    </a>
                    <span class="block text-xs" :class="muted">
                      {{ match(r).differences.join('; ') }}
                    </span>
                  </td>
                  <td class="px-3 py-2 max-w-xs">
                    <span class="block text-xs">{{
                      suggestion(r).reason
                    }}</span>
                    <Button
                      v-if="
                        suggestion(r).action &&
                        suggestion(r).action !== choice(r).action
                      "
                      class="mt-1"
                      @click="setAction(r, suggestion(r).action!)"
                    >
                      {{ actionLabel(suggestion(r).action!) }}
                    </Button>
                  </td>
                  <td class="px-3 py-2 w-56">
                    <select
                      :value="choice(r).action"
                      :class="[inputClass, 'w-full']"
                      :aria-label="t`Action`"
                      @change="setAction(r, value($event) as ImsAction)"
                    >
                      <option
                        v-for="a in actions"
                        :key="a"
                        :value="a"
                        :disabled="!canChoose(r, a)"
                      >
                        {{ actionLabel(a) }}
                      </option>
                    </select>
                    <template v-if="takesItcInputs(r, choice(r).action)">
                      <label class="mt-2 flex items-center gap-2 text-xs">
                        {{ t`Reduce ITC` }}
                        <select
                          :value="choice(r).itcReduce"
                          :class="inputClass"
                          @change="setReduce(r, value($event))"
                        >
                          <option value="Y">{{ t`Yes` }}</option>
                          <option value="N">{{ t`No` }}</option>
                        </select>
                      </label>
                      <template v-if="choice(r).itcReduce === 'Y'">
                        <label
                          v-for="head in declarableHeads(r)"
                          :key="head"
                          class="mt-1 flex items-center gap-2 text-xs"
                        >
                          <span class="w-10 uppercase">{{ head }}</span>
                          <input
                            :value="choice(r).declared[head]"
                            :class="[inputClass, 'w-full']"
                            type="text"
                            inputmode="decimal"
                            :placeholder="t`All of it`"
                            @change="setDeclared(r, head, value($event))"
                          />
                        </label>
                      </template>
                    </template>
                    <input
                      v-if="canHaveRemarks(r, choice(r))"
                      :value="choice(r).remarks"
                      :class="[inputClass, 'mt-2 w-full']"
                      :maxlength="remarksLimit"
                      :placeholder="t`Remarks`"
                      :aria-label="t`Remarks`"
                      type="text"
                      @change="update(r, { remarks: value($event) })"
                    />
                    <span
                      v-if="problem(r)"
                      class="mt-1 block text-xs"
                      :class="red"
                    >
                      {{ problem(r) }}
                    </span>
                  </td>
                </tr>
                <tr v-if="!filtered.length">
                  <td colspan="6" class="px-3 py-3" :class="muted">
                    {{ t`No entries.` }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <Button
            v-if="filtered.length > shown.length"
            class="mt-3"
            @click="limit += 100"
          >
            {{ t`Show more` }}
          </Button>
        </section>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { reactive, ref, shallowRef } from 'vue';
import type { ImsChoice } from '../../regional/in/ims/buildIms';
import type { ImsMatch, ImsMatchStatus } from '../../regional/in/ims/matchIms';
import type { ImsFile, ImsSection } from '../../regional/in/ims/parseIms';

// Kept outside the component so that leaving the page keeps the choices.
const file = shallowRef<ImsFile>();
const fileName = ref('');
const company = ref('');
const matches = shallowRef(new Map<string, ImsMatch>());
const choices = reactive(new Map<string, ImsChoice>());
const statusFilter = ref<ImsMatchStatus | null>(null);
const sectionFilter = ref<ImsSection | ''>('');
const actionFilter = ref('');
const search = ref('');
const limit = ref(100);
</script>

<script setup lang="ts">
import { t } from 'fyo';
import Button from 'src/components/Button.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { fyo } from 'src/initFyo';
import { getSavePath, routeTo } from 'src/utils/ui';
import { computed, onActivated, watch } from 'vue';
import { getBookPurchaseDocuments } from '../../regional/in/gstr2b/bookDocuments';
import {
  buildIms,
  canChoose,
  canHaveRemarks,
  choiceProblem,
  declarableHeads,
  initialChoice,
  isChanged,
  remarksLimit,
  takesItcInputs,
  withAction,
} from '../../regional/in/ims/buildIms';
import {
  imsBookRange,
  imsMatchStatuses,
  matchIms,
} from '../../regional/in/ims/matchIms';
import {
  imsSections,
  parseIms,
  taxHeads,
} from '../../regional/in/ims/parseIms';
import type {
  ImsAction,
  ImsRecord,
  TaxHead,
} from '../../regional/in/ims/parseIms';
import { suggestIms } from '../../regional/in/ims/suggest';

const inputClass =
  'h-8 field-box px-2 bg-transparent dark:text-gray-100 dark:bg-gray-900';
const muted = 'text-gray-600 dark:text-gray-400';
const red = 'text-red-600 dark:text-red-400';
const th = 'px-3 py-2 text-start';
const actions: ImsAction[] = ['N', 'A', 'R', 'P'];

const busy = ref(false);
const errorMessage = ref('');
const notice = ref('');

const otherGstin = computed(() => {
  const own = String(fyo.singles.AccountingSettings?.gstin ?? '')
    .trim()
    .toUpperCase();
  return own && file.value && own !== file.value.gstin ? own : '';
});

const filtered = computed(() => {
  const needle = search.value.trim().toLowerCase();
  return (file.value?.records ?? []).filter(
    (r) =>
      (!statusFilter.value || match(r).status === statusFilter.value) &&
      (!sectionFilter.value || r.section === sectionFilter.value) &&
      (!actionFilter.value || choice(r).action === actionFilter.value) &&
      (!needle ||
        [r.tradeName, r.gstin, r.number].some((v) =>
          v.toLowerCase().includes(needle)
        ))
  );
});
const shown = computed(() => filtered.value.slice(0, limit.value));
const changed = computed(
  () =>
    (file.value?.records ?? []).filter((r) => isChanged(r, choice(r))).length
);

watch([statusFilter, sectionFilter, actionFilter, search], () => {
  limit.value = 100;
});

onActivated(async () => {
  if (company.value !== (fyo.db.dbPath ?? '')) {
    clear();
  }
  // Purchase entries may have changed since the page was last open.
  await compare();
});

function clear() {
  file.value = undefined;
  fileName.value = '';
  matches.value = new Map();
  choices.clear();
  statusFilter.value = null;
  sectionFilter.value = '';
  actionFilter.value = '';
  search.value = '';
}

function choice(r: ImsRecord) {
  return choices.get(r.id) ?? initialChoice(r);
}

function match(r: ImsRecord): ImsMatch {
  return (
    matches.value.get(r.id) ?? { status: 'Missing in books', differences: [] }
  );
}

const suggestion = (r: ImsRecord) => suggestIms(r, match(r));

/** Only what the user has touched is checked. */
const problem = (r: ImsRecord) =>
  isChanged(r, choice(r)) ? choiceProblem(r, choice(r)) : null;

const value = (event: Event) =>
  (event.target as HTMLInputElement | HTMLSelectElement).value;

function update(r: ImsRecord, change: Partial<ImsChoice>) {
  const next = { ...choice(r), ...change };
  if (!canHaveRemarks(r, next)) {
    next.remarks = '';
  }
  choices.set(r.id, next);
}

function setAction(r: ImsRecord, action: ImsAction) {
  const next = withAction(r, choice(r), action);
  if (next) {
    choices.set(r.id, next);
  }
  return !!next;
}

function setReduce(r: ImsRecord, answer: string) {
  update(r, {
    itcReduce: answer === 'N' ? 'N' : 'Y',
    declared: { igst: '', cgst: '', sgst: '', cess: '' },
  });
}

function setDeclared(r: ImsRecord, head: TaxHead, amount: string) {
  const declared = { ...choice(r).declared, [head]: amount.trim() };
  // Central and state tax are always equal.
  if (head === 'cgst') declared.sgst = declared.cgst;
  if (head === 'sgst') declared.cgst = declared.sgst;
  update(r, { declared });
}

function setListed(event: Event) {
  const action = value(event) as ImsAction | '';
  (event.target as HTMLSelectElement).value = '';
  if (!action) return;
  // Copy first: with an action filter, rows leave the list as they change.
  const rows = [...filtered.value];
  const refused = rows.filter((r) => !setAction(r, action)).length;
  notice.value = refused
    ? t`${String(
        refused
      )} records cannot be kept pending and were left as they were.`
    : '';
}

function acceptMatched() {
  let accepted = 0;
  for (const r of file.value?.records ?? []) {
    // Never override an action already chosen here or on the portal.
    if (match(r).status === 'Matched' && choice(r).action === 'N') {
      setAction(r, 'A');
      accepted++;
    }
  }
  notice.value = t`${String(accepted)} matching records marked as accepted.`;
}

function count(status: ImsMatchStatus | null) {
  const records = file.value?.records ?? [];
  return status
    ? records.filter((r) => match(r).status === status).length
    : records.length;
}

function money(amount: string) {
  return fyo.format(fyo.pesa(amount), 'Currency');
}

function tax(r: ImsRecord) {
  return taxHeads.reduce((sum, h) => sum.add(fyo.pesa(r[h])), fyo.pesa(0))
    .store;
}

function statusLabel(status: ImsMatchStatus) {
  const labels: Record<ImsMatchStatus, string> = {
    Matched: t`Matched`,
    Mismatch: t`Mismatch`,
    Probable: t`Probable`,
    'Missing in books': t`Missing in books`,
    Replaced: t`Amended`,
  };
  return labels[status];
}

function actionLabel(action: ImsAction) {
  return {
    N: t`No action`,
    A: t`Accept`,
    R: t`Reject`,
    P: t`Keep pending`,
  }[action];
}

function sectionLabel(section: ImsSection) {
  return {
    b2b: t`Invoice`,
    b2ba: t`Amended invoice`,
    b2bdn: t`Debit note`,
    b2bdna: t`Amended debit note`,
    b2bcn: t`Credit note`,
    b2bcna: t`Amended credit note`,
    ecom: t`E-commerce document`,
    ecoma: t`Amended e-commerce document`,
  }[section];
}

async function openInvoice(name: string) {
  await routeTo(`/edit/PurchaseInvoice/${name}`);
}

async function compare() {
  if (!file.value) return;
  busy.value = true;
  try {
    const today = new Date().toLocaleDateString('en-CA');
    const { fromDate, toDate } = imsBookRange(file.value.records, today);
    const books = await getBookPurchaseDocuments(fyo, fromDate, toDate);
    matches.value = matchIms(file.value.records, books);
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function pickFile() {
  errorMessage.value = '';
  notice.value = '';
  try {
    const { canceled, success, name, data } = await ipc.selectFile({
      title: t`Select IMS JSON`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled) return;
    if (!success) throw new Error(t`Could not read the selected file.`);

    const parsed = parseIms(JSON.parse(new TextDecoder().decode(data)));
    clear();
    file.value = parsed;
    fileName.value = name;
    company.value = fyo.db.dbPath ?? '';
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
    return;
  }
  await compare();
}

async function exportJson() {
  if (!file.value) return;
  errorMessage.value = '';
  notice.value = '';
  try {
    const { gstin, records } = file.value;
    const upload = buildIms(gstin, records, choices);
    const stamp = new Date().toLocaleDateString('en-GB').replace(/\//g, '');
    const { canceled, filePath } = await getSavePath(
      `${stamp}_${gstin}_IMS_Output_JSON`,
      'json'
    );
    if (canceled || !filePath) return;
    await ipc.saveData(JSON.stringify(upload), filePath);
    notice.value = t`Saved. Upload this file on the GST portal under Invoice Management System.`;
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}
</script>
