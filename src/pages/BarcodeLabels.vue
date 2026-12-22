<template>
  <div class="flex flex-col overflow-hidden w-full">
    <PageHeader :title="t`Barcode Labels`">
      <Button type="primary" :disabled="!canPrint" @click="print(false)">
        {{ t`Save as PDF` }}
      </Button>
      <Button type="primary" :disabled="!canPrint" @click="print(true)">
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
        <p
          v-if="!fyo.singles.InventorySettings?.enableBarcodes"
          class="py-3 text-orange-600"
        >
          {{
            t`To scan these labels in POS, turn on Enable Barcodes in Inventory settings.`
          }}
        </p>

        <section class="py-5">
          <div class="flex flex-wrap items-end gap-3">
            <label class="flex flex-col gap-1">
              {{ t`Fill from` }}
              <select
                v-model="sourceType"
                :class="inputClass"
                @change="loadSources"
              >
                <option value="PurchaseReceipt">
                  {{ t`Purchase Receipt` }}
                </option>
                <option value="PurchaseInvoice">
                  {{ t`Purchase Invoice` }}
                </option>
              </select>
            </label>
            <label class="flex flex-col gap-1">
              {{ t`Number` }}
              <select v-model="source" :class="inputClass">
                <option value="">{{ t`Select` }}</option>
                <option v-for="s in sources" :key="s.name" :value="s.name">
                  {{ s.name }} - {{ s.party }}
                </option>
              </select>
            </label>
            <Button :disabled="!source" @click="fill">{{ t`Fill` }}</Button>
            <Link
              :key="pickerKey"
              class="w-60 ms-auto"
              :border="true"
              :df="itemField"
              value=""
              @change="addItem"
            />
          </div>

          <table v-if="rows.length" class="mt-4 w-full">
            <thead>
              <tr class="border-b dark:border-gray-800">
                <th class="py-1 text-start">{{ t`Item` }}</th>
                <th class="py-1 text-start">{{ t`Barcode` }}</th>
                <th class="py-1 text-end w-32">{{ t`Labels` }}</th>
                <th class="py-1 w-10"></th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, i) in rows"
                :key="row.item"
                class="border-b dark:border-gray-800"
              >
                <td class="py-1">{{ row.item }}</td>
                <td class="py-1">
                  <span v-if="row.barcode">{{ row.barcode }}</span>
                  <Button v-else-if="canEditItem" @click="giveBarcode(row)">
                    {{ t`Give a barcode` }}
                  </Button>
                  <span v-else class="text-red-600">{{ t`No barcode` }}</span>
                </td>
                <td class="py-1 text-end">
                  <input
                    v-model.number="row.count"
                    type="number"
                    min="0"
                    step="1"
                    :class="[inputClass, 'w-24 text-end']"
                    :aria-label="t`Number of labels for ${row.item}`"
                  />
                </td>
                <td class="py-1 text-end">
                  <button :aria-label="t`Remove`" @click="rows.splice(i, 1)">
                    <feather-icon name="x" class="w-4 h-4" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="mt-4 text-gray-600 dark:text-gray-400">
            {{ t`Add items, or fill them from a purchase.` }}
          </p>
        </section>

        <section class="py-5">
          <div class="flex flex-wrap items-end gap-4">
            <label class="flex flex-col gap-1">
              {{ t`Label sheet` }}
              <select v-model="presetId" :class="inputClass">
                <option v-for="p in presets" :key="p.id" :value="p.id">
                  {{ presetNames[p.id] }}
                </option>
              </select>
            </label>
            <label v-if="perPage > 1" class="flex flex-col gap-1">
              {{ t`Used labels to skip` }}
              <input
                v-model.number="skip"
                type="number"
                min="0"
                :max="perPage - 1"
                :class="[inputClass, 'w-32']"
              />
            </label>
            <label
              v-for="line in lineOptions"
              :key="line.key"
              class="flex items-center gap-2 h-8"
            >
              <input v-model="lines[line.key]" type="checkbox" />
              {{ line.label }}
            </label>
          </div>
        </section>

        <section class="py-5">
          <p v-if="problem" class="text-red-600">{{ problem }}</p>
          <template v-else-if="pages.length">
            <p class="mb-3">
              {{ t`${labels.length} labels on ${pages.length} pages` }}
              <span v-if="pages.length > previewLimit">
                {{ t`(showing the first ${previewLimit})` }}
              </span>
            </p>
            <div class="flex flex-col gap-4 overflow-x-auto">
              <div
                v-for="(page, i) in pages.slice(0, previewLimit)"
                :key="i"
                class="border shadow-sm w-max bg-white"
                :style="{ zoom: preset.pageWidth > 100 ? 1 : 2 }"
                v-html="page"
              ></div>
            </div>
          </template>
          <p v-else class="text-gray-600 dark:text-gray-400">
            {{ t`The preview appears here.` }}
          </p>
        </section>
      </div>
    </div>
  </div>
</template>
<script lang="ts">
import { t } from 'fyo';
import { Verb } from 'fyo/telemetry/types';
import { ModelNameEnum } from 'models/types';
import { Money } from 'pesa';
import { Field } from 'schemas/types';
import Button from 'src/components/Button.vue';
import Link from 'src/components/Controls/Link.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { handleErrorWithDialog } from 'src/errorHandling';
import { getPathAndMakePDF } from 'src/utils/printTemplates';
import { can } from 'src/utils/session';
import {
  getInternalBarcode,
  getLabelPages,
  getQuantitiesByItem,
  Label,
  LabelLines,
  LabelPreset,
  labelPresets,
  MAX_LABELS,
} from 'utils/barcodeLabels';
import { defineComponent } from 'vue';

type ItemRow = {
  item: string;
  barcode: string;
  price: string;
  count: number;
};

export default defineComponent({
  name: 'BarcodeLabels',
  components: { PageHeader, Button, Link },
  data() {
    return {
      inputClass:
        'h-8 rounded-md border px-2 bg-transparent dark:border-gray-700 dark:text-gray-100',
      presets: labelPresets,
      presetId: labelPresets[0].id,
      previewLimit: 3,
      sourceType: 'PurchaseReceipt',
      source: '',
      sources: [],
      rows: [],
      skip: 0,
      pickerKey: 0,
      lines: { company: true, name: true, price: true, code: true },
    } as {
      inputClass: string;
      presets: LabelPreset[];
      presetId: string;
      previewLimit: number;
      sourceType: 'PurchaseReceipt' | 'PurchaseInvoice';
      source: string;
      sources: { name: string; party: string }[];
      rows: ItemRow[];
      skip: number;
      pickerKey: number;
      lines: LabelLines;
    };
  },
  computed: {
    preset(): LabelPreset {
      return this.presets.find((p) => p.id === this.presetId)!;
    },
    perPage(): number {
      return this.preset.columns * this.preset.rows;
    },
    presetNames(): Record<string, string> {
      return {
        'a4-65': t`A4, 65 labels of 38 x 21 mm`,
        'a4-24': t`A4, 24 labels of 64 x 34 mm`,
        'roll-50x25': t`Thermal roll, 50 x 25 mm`,
        'roll-38x25': t`Thermal roll, 38 x 25 mm, 2 across`,
      };
    },
    lineOptions(): { key: keyof LabelLines; label: string }[] {
      return [
        { key: 'company', label: t`Company name` },
        { key: 'name', label: t`Item name` },
        { key: 'price', label: t`MRP/Price` },
        { key: 'code', label: t`Barcode text` },
      ];
    },
    itemField(): Field {
      return {
        fieldname: 'item',
        fieldtype: 'Link',
        label: t`Item`,
        target: 'Item',
        placeholder: t`Add an item`,
      } as Field;
    },
    canEditItem(): boolean {
      return can('edit', ModelNameEnum.Item);
    },
    total(): number {
      return this.rows.reduce((sum, row) => sum + this.getCount(row), 0);
    },
    labels(): Label[] {
      if (this.total > MAX_LABELS) {
        return [];
      }

      return this.rows.flatMap((row) =>
        row.barcode
          ? Array<Label>(this.getCount(row)).fill({
              barcode: row.barcode,
              name: row.item,
              price: row.price,
            })
          : []
      );
    },
    layout(): { pages: string[]; problem: string } {
      if (this.total > MAX_LABELS) {
        return {
          pages: [],
          problem: t`At most ${MAX_LABELS} labels can be printed at once.`,
        };
      }

      const company = String(
        this.fyo.singles.PrintSettings?.companyName ??
          this.fyo.singles.AccountingSettings?.companyName ??
          ''
      );
      try {
        const pages = getLabelPages(
          this.labels,
          this.preset,
          this.lines,
          company,
          this.skip
        );
        const missing = this.rows.filter(
          (row) => !row.barcode && this.getCount(row)
        ).length;
        return {
          pages,
          problem: missing
            ? t`${missing} items have no barcode. Give them one or set their labels to 0.`
            : '',
        };
      } catch (error) {
        return { pages: [], problem: (error as Error).message };
      }
    },
    pages(): string[] {
      return this.layout.pages;
    },
    problem(): string {
      return this.layout.problem;
    },
    canPrint(): boolean {
      return !this.problem && this.pages.length > 0;
    },
  },
  async activated() {
    await this.loadSources();
  },
  methods: {
    getCount(row: ItemRow): number {
      return Math.max(Math.trunc(Number(row.count) || 0), 0);
    },
    async loadSources() {
      this.source = '';
      this.sources = (await this.fyo.db.getAll(this.sourceType, {
        fields: ['name', 'party'],
        filters: { submitted: true, cancelled: false, returnAgainst: null },
        orderBy: ['date', 'created'],
        order: 'desc',
        limit: 200,
      })) as { name: string; party: string }[];
    },
    async getRow(item: string, count: number): Promise<ItemRow> {
      const doc = await this.fyo.doc.getDoc(ModelNameEnum.Item, item);
      const rate = (doc.rate as Money | undefined) ?? this.fyo.pesa(0);
      return {
        item,
        count,
        barcode: (doc.barcode as string | undefined) ?? '',
        price: rate.isZero()
          ? ''
          : t`Price: ${this.fyo.format(rate, 'Currency')}`,
      };
    },
    async addItem(item: string) {
      // A fresh picker, ready for the next item.
      this.pickerKey += 1;
      if (
        !item ||
        this.rows.some((row) => row.item === item) ||
        !(await this.fyo.db.exists(ModelNameEnum.Item, item))
      ) {
        return;
      }

      this.rows.push(await this.getRow(item, 1));
    },
    async fill() {
      try {
        const doc = await this.fyo.doc.getDoc(this.sourceType, this.source);
        const quantities = getQuantitiesByItem(
          (doc.items ?? []) as unknown as {
            item?: string;
            quantity?: number;
          }[]
        );
        this.rows = await Promise.all(
          quantities.map(({ item, count }) => this.getRow(item, count))
        );
      } catch (error) {
        await handleErrorWithDialog(error);
      }
    },
    async giveBarcode(row: ItemRow) {
      try {
        const items = (await this.fyo.db.getAll(ModelNameEnum.Item, {
          fields: ['barcode'],
        })) as { barcode?: string }[];
        const doc = await this.fyo.doc.getDoc(ModelNameEnum.Item, row.item);
        // Keep a barcode entered elsewhere since this row was added.
        if (!doc.barcode) {
          const taken = new Set(items.map((i) => i.barcode ?? ''));
          await doc.set('barcode', getInternalBarcode(taken));
          await doc.sync();
        }

        row.barcode = doc.barcode as string;
      } catch (error) {
        await handleErrorWithDialog(error);
      }
    },
    async print(shouldPrint: boolean) {
      const { pageWidth, pageHeight } = this.preset;
      // The page size in CSS tells the print dialog the label paper size.
      const pageStyle = `<style>@page { size: ${pageWidth}mm ${pageHeight}mm; margin: 0 }</style>`;
      try {
        await getPathAndMakePDF(
          t`Barcode Labels`,
          pageStyle + this.pages.join(''),
          pageWidth / 10,
          pageHeight / 10,
          shouldPrint
        );
        this.fyo.telemetry.log(Verb.Printed, ModelNameEnum.Item);
      } catch (error) {
        await handleErrorWithDialog(error);
      }
    },
  },
});
</script>
