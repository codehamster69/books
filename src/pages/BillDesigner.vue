<template>
  <div class="flex flex-col flex-1 overflow-hidden bg-gray-25 dark:bg-gray-875">
    <PageHeader :border="true" :title="t`Bill Designer`">
      <AutoComplete
        v-if="invoiceNames.length"
        :df="{
          fieldtype: 'AutoComplete',
          fieldname: 'previewInvoice',
          label: t`Preview Invoice`,
          options: invoiceNames.map((n) => ({ label: n, value: n })),
        }"
        input-class="text-base py-0 h-8"
        class="w-40"
        :border="true"
        :value="invoiceName ?? ''"
        @change="onInvoiceChange"
      />
      <Button class="text-xs" @click="toggleLayout">
        {{
          previewTemplate === GST_INVOICE_TEMPLATE
            ? t`Show Dot Matrix`
            : t`Show GST Invoice`
        }}
      </Button>
      <Button
        v-if="!isDefaultLayout && previewTemplate === GST_INVOICE_TEMPLATE"
        class="text-xs"
        :disabled="!templateDoc"
        @click="useForSalesInvoices"
      >
        {{ t`Use for Sales Invoices` }}
      </Button>
      <Button class="text-xs" type="primary" :disabled="!dirty" @click="save">
        {{ t`Save` }}
      </Button>
    </PageHeader>

    <div class="flex flex-1 overflow-hidden">
      <!-- Options -->
      <div
        class="
          w-96
          flex-shrink-0
          overflow-auto
          custom-scroll custom-scroll-thumb1
          border-e
          dark:border-gray-800
          bg-white
          dark:bg-gray-890
        "
      >
        <p
          class="
            p-4
            text-sm text-gray-600
            dark:text-gray-400
            border-b
            dark:border-gray-800
          "
        >
          {{
            t`Change any option and the bill on the right updates. Save keeps it for every company user. Copies apply to all sales invoice, purchase and delivery note templates.`
          }}
        </p>
        <CommonFormSection
          v-for="([name, fields], idx) in sections"
          :key="name + idx"
          class="p-4"
          :class="idx !== 0 ? 'border-t dark:border-gray-800' : ''"
          :show-title="true"
          :title="sectionLabels[name] ?? name"
          :fields="fields"
          :doc="(printSettings as Doc)"
          :errors="errors"
          @value-change="onValueChange"
        />
      </div>

      <!-- Live preview -->
      <div class="flex-1 overflow-auto custom-scroll custom-scroll-thumb1 p-4">
        <p v-if="message" class="text-sm text-gray-700 dark:text-gray-300 mb-2">
          {{ message }}
        </p>
        <PrintContainer
          v-if="preview && values"
          :key="previewKey"
          :print-schema-name="schemaName"
          :template="preview.template"
          :values="values"
          :scale="scale"
          :width="preview.width"
          :height="preview.height"
          :copies="copies"
        />
      </div>
    </div>
  </div>
</template>
<script lang="ts">
import { Doc } from 'fyo/model/doc';
import { DocValue } from 'fyo/core/types';
import { ModelNameEnum } from 'models/types';
import { Field } from 'schemas/types';
import Button from 'src/components/Button.vue';
import AutoComplete from 'src/components/Controls/AutoComplete.vue';
import PageHeader from 'src/components/PageHeader.vue';
import { handleErrorWithDialog } from 'src/errorHandling';
import { getErrorMessage } from 'src/utils';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import { getPrintTemplatePropValues } from 'src/utils/printTemplates';
import { getCopyLabels } from 'utils/billLayout';
import { PrintValues } from 'src/utils/types';
import { getFieldsGroupedByTabAndSection } from 'src/utils/ui';
import { computed, defineComponent } from 'vue';
import CommonFormSection from './CommonForm/CommonFormSection.vue';
import PrintContainer from './TemplateBuilder/PrintContainer.vue';

const GST_INVOICE_TEMPLATE = 'GST Invoice - Sales Invoice';
const DOT_MATRIX_TEMPLATE = 'Dot Matrix - Sales Invoice';
const DESIGNER_SECTIONS = [
  'Bill Layout',
  'Copies and Letterhead',
  'Bank and UPI',
  'Signature',
  'Dot Matrix',
  'Customizations',
  'Default',
  'Contacts',
];

export default defineComponent({
  name: 'BillDesigner',
  components: {
    AutoComplete,
    Button,
    CommonFormSection,
    PageHeader,
    PrintContainer,
  },
  provide() {
    return { doc: computed(() => this.printSettings) };
  },
  setup() {
    return { GST_INVOICE_TEMPLATE };
  },
  data() {
    return {
      previewTemplate: GST_INVOICE_TEMPLATE as string,
      schemaName: ModelNameEnum.SalesInvoice as string,
      invoiceNames: [] as string[],
      invoiceName: null as string | null,
      templateDoc: null as Doc | null,
      values: null as PrintValues | null,
      errors: {} as Record<string, string>,
      dirty: false,
      previewKey: 0,
      scale: 0.75,
      defaultTemplate: '' as string,
      sectionsVersion: 0,
    };
  },
  computed: {
    printSettings(): Doc | null {
      return fyo.singles.PrintSettings ?? null;
    },
    sections(): [string, Field[]][] {
      // Re-evaluated on every change so dependent fields can hide or show.
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      this.sectionsVersion;
      const doc = this.printSettings;
      if (!doc) {
        return [];
      }

      const grouped = getFieldsGroupedByTabAndSection(doc.schema, doc);
      const bySection = new Map<string, Field[]>();
      for (const sections of grouped.values()) {
        for (const [name, fields] of sections) {
          bySection.set(name, [...(bySection.get(name) ?? []), ...fields]);
        }
      }

      return DESIGNER_SECTIONS.filter((s) => bySection.has(s)).map((s) => [
        s,
        bySection.get(s)!,
      ]);
    },
    sectionLabels(): Record<string, string> {
      return {
        'Bill Layout': this.t`Bill Layout`,
        'Copies and Letterhead': this.t`Copies and Letterhead`,
        'Bank and UPI': this.t`Bank and UPI`,
        Signature: this.t`Signature`,
        'Dot Matrix': this.t`Dot Matrix Printer`,
        Customizations: this.t`Look`,
        Default: this.t`Company`,
        Contacts: this.t`Contact Details`,
      };
    },
    copies(): string[] {
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      this.previewKey;
      const settings = this.printSettings;
      return getCopyLabels(
        settings?.printCopies as string | undefined,
        settings?.copyLabels as string | undefined
      );
    },
    preview(): { template: string; width: number; height: number } | null {
      const doc = this.templateDoc;
      if (!doc) {
        return null;
      }

      return {
        template: (doc.template as string | undefined) ?? '',
        width: (doc.width as number | undefined) || 21,
        height: (doc.height as number | undefined) || 29.7,
      };
    },
    isDefaultLayout(): boolean {
      return this.defaultTemplate === GST_INVOICE_TEMPLATE;
    },
    message(): string {
      if (!this.templateDoc) {
        return this
          .t`This layout was not found. Reopen the company to load it.`;
      }

      if (!this.invoiceNames.length) {
        return this.t`Make a sales invoice to see a preview of your bill.`;
      }

      return '';
    },
  },
  async activated() {
    await this.initialize();
  },
  async deactivated() {
    if (this.dirty) {
      await this.printSettings?.load();
      this.dirty = false;
    }
  },
  methods: {
    async initialize() {
      this.defaultTemplate =
        (fyo.singles.Defaults?.salesInvoicePrintTemplate as string) ?? '';
      await this.loadTemplate();

      const invoices = (await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
        fields: ['name'],
        filters: { cancelled: false },
        orderBy: 'date',
        order: 'desc',
        limit: 50,
      })) as { name: string }[];
      this.invoiceNames = invoices.map(({ name }) => name);
      this.invoiceName ??= this.invoiceNames[0] ?? null;
      this.setScale();
      await this.refresh();
    },
    async loadTemplate() {
      try {
        this.templateDoc = await fyo.doc.getDoc(
          ModelNameEnum.PrintTemplate,
          this.previewTemplate
        );
      } catch {
        this.templateDoc = null;
      }
    },
    async toggleLayout() {
      this.previewTemplate =
        this.previewTemplate === GST_INVOICE_TEMPLATE
          ? DOT_MATRIX_TEMPLATE
          : GST_INVOICE_TEMPLATE;
      await this.loadTemplate();
      this.previewKey += 1;
    },
    setScale() {
      const width = ((this.templateDoc?.width as number) || 21) * 37.8;
      const available = window.innerWidth - 24 * 16 - 12 * 16 - 64;
      this.scale = Math.max(Math.min(available / width, 1), 0.4);
    },
    async refresh() {
      if (!this.invoiceName) {
        this.values = null;
        return;
      }

      try {
        const doc = await fyo.doc.getDoc(this.schemaName, this.invoiceName);
        this.values = await getPrintTemplatePropValues(doc);
        this.previewKey += 1;
      } catch (error) {
        await handleErrorWithDialog(error);
      }
    },
    async onInvoiceChange(value: string | null) {
      this.invoiceName = value || null;
      await this.refresh();
    },
    async onValueChange(field: Field, value: DocValue) {
      const { fieldname } = field;
      delete this.errors[fieldname];
      try {
        await this.printSettings?.set(fieldname, value ?? '');
        this.dirty = true;
      } catch (err) {
        if (err instanceof Error) {
          this.errors[fieldname] = getErrorMessage(
            err,
            this.printSettings ?? undefined
          );
        }
      }

      this.sectionsVersion += 1;
      await this.refresh();
    },
    async save() {
      try {
        await this.printSettings?.sync();
        this.dirty = false;
        showToast({ type: 'success', message: this.t`Bill layout saved` });
      } catch (error) {
        await handleErrorWithDialog(error, this.printSettings ?? undefined);
      }
    },
    async useForSalesInvoices() {
      const defaults = fyo.singles.Defaults;
      if (!defaults) {
        return;
      }

      try {
        await defaults.setAndSync(
          'salesInvoicePrintTemplate',
          GST_INVOICE_TEMPLATE
        );
        this.defaultTemplate = GST_INVOICE_TEMPLATE;
        showToast({
          type: 'success',
          message: this.t`Sales invoices now print with this layout`,
        });
      } catch (error) {
        await handleErrorWithDialog(error, defaults);
      }
    },
  },
});
</script>
