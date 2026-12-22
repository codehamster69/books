<template>
  <Modal :open-modal="open" @closemodal="close">
    <div class="w-form p-4 text-sm text-gray-900 dark:text-gray-100">
      <h2 class="text-base font-semibold">{{ t`Print all` }}</h2>

      <p v-if="!names.length" class="mt-3">
        {{ t`No entries in this list to print.` }}
      </p>
      <p v-else-if="names.length > limit" class="mt-3 text-red-600">
        {{
          t`This list has ${names.length} entries. At most ${limit} can be printed at once. Use the filters to narrow the list.`
        }}
      </p>
      <template v-else>
        <p class="mt-3">
          {{
            t`${toPrint.length} of ${names.length} entries in this list will be printed.`
          }}
        </p>
        <label v-if="inactive.length" class="mt-2 flex items-center gap-2">
          <input v-model="leaveOut" type="checkbox" :disabled="busy" />
          {{ t`Leave out ${inactive.length} draft or cancelled entries` }}
        </label>
        <p class="mt-2 text-gray-600 dark:text-gray-400">
          {{ templateDoc ? t`Template: ${templateDoc.name!}` : '' }}
        </p>
      </template>

      <p v-if="errorMessage" class="mt-3 text-red-600">{{ errorMessage }}</p>
      <p v-if="busy" class="mt-3" role="status">
        {{ t`Preparing ${done} of ${toPrint.length}` }}
      </p>

      <div class="mt-4 flex justify-end gap-2">
        <Button @click="close">{{ busy ? t`Stop` : t`Close` }}</Button>
        <Button type="primary" :disabled="!canPrint" @click="run(false)">
          {{ t`Save as PDF` }}
        </Button>
        <Button type="primary" :disabled="!canPrint" @click="run(true)">
          {{ t`Print` }}
        </Button>
      </div>

      <!-- One document at a time is rendered here and its HTML collected -->
      <div v-if="current && templateDoc?.template" class="hidden">
        <PrintContainer
          ref="container"
          :print-schema-name="schemaName"
          :template="templateDoc.template"
          :values="current.values"
          :copies="current.copies"
          :width="templateDoc.width"
          :height="templateDoc.height"
        />
      </div>
    </div>
  </Modal>
</template>
<script lang="ts">
import { Verb } from 'fyo/telemetry/types';
import { PrintTemplate } from 'models/baseModels/PrintTemplate';
import { ModelNameEnum } from 'models/types';
import Button from 'src/components/Button.vue';
import Modal from 'src/components/Modal.vue';
import { handleErrorWithDialog } from 'src/errorHandling';
import PrintContainer from 'src/pages/TemplateBuilder/PrintContainer.vue';
import {
  getPathAndMakePDF,
  getPrintCopyLabels,
  getPrintTemplatePropValues,
} from 'src/utils/printTemplates';
import { PrintValues } from 'src/utils/types';
import { joinPrintPages, MAX_PRINT_ALL } from 'utils/printPages';
import { defineComponent, PropType } from 'vue';

type Row = { name: string; submitted?: unknown; cancelled?: unknown };

export default defineComponent({
  name: 'PrintAllModal',
  components: { Modal, Button, PrintContainer },
  props: {
    open: Boolean,
    schemaName: { type: String, required: true },
    rows: { type: Array as PropType<Row[]>, default: () => [] },
  },
  emits: ['close'],
  data() {
    return {
      limit: MAX_PRINT_ALL,
      templateDoc: null,
      current: null,
      leaveOut: false,
      busy: false,
      done: 0,
      // Bumped to abandon a run that is in progress.
      runId: 0,
      errorMessage: '',
    } as {
      limit: number;
      templateDoc: null | PrintTemplate;
      current: null | { values: PrintValues; copies: string[] };
      leaveOut: boolean;
      busy: boolean;
      done: number;
      runId: number;
      errorMessage: string;
    };
  },
  computed: {
    names(): string[] {
      return this.rows.map((r) => r.name);
    },
    inactive(): string[] {
      if (!this.fyo.schemaMap[this.schemaName]?.isSubmittable) {
        return [];
      }

      return this.rows
        .filter((r) => !r.submitted || r.cancelled)
        .map((r) => r.name);
    },
    toPrint(): string[] {
      if (!this.leaveOut) {
        return this.names;
      }

      const inactive = new Set(this.inactive);
      return this.names.filter((n) => !inactive.has(n));
    },
    canPrint(): boolean {
      return (
        !this.busy &&
        !!this.templateDoc?.template &&
        this.toPrint.length > 0 &&
        this.names.length <= this.limit
      );
    },
  },
  watch: {
    async open(value: boolean) {
      if (!value) {
        return;
      }

      this.errorMessage = '';
      this.leaveOut = false;
      this.templateDoc = null;
      try {
        await this.setTemplate();
      } catch (error) {
        await handleErrorWithDialog(error);
      }
    },
  },
  deactivated() {
    this.close();
  },
  methods: {
    close() {
      this.runId += 1;
      this.busy = false;
      this.current = null;
      this.$emit('close');
    },
    /** The type's default template, else its first, as in Print View. */
    async setTemplate() {
      const key =
        this.schemaName[0].toLowerCase() +
        this.schemaName.slice(1) +
        ModelNameEnum.PrintTemplate;
      let name = this.fyo.singles.Defaults?.get(key) as string | undefined;
      if (!name) {
        const list = (await this.fyo.db.getAllRaw(ModelNameEnum.PrintTemplate, {
          filters: { type: this.schemaName },
        })) as { name: string }[];
        name = list[0]?.name;
      }

      if (!name) {
        this.templateDoc = null;
        this.errorMessage = this.t`There is no print template for this type.`;
        return;
      }

      this.templateDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.PrintTemplate,
        name
      )) as PrintTemplate;
    },
    async run(shouldPrint: boolean) {
      const runId = ++this.runId;
      const names = [...this.toPrint];
      const pages: string[] = [];
      this.busy = true;
      this.done = 0;
      this.errorMessage = '';

      try {
        for (const name of names) {
          const html = await this.render(name);
          if (runId !== this.runId) {
            return;
          }

          pages.push(html);
          this.done = pages.length;
          // Let the progress text paint between documents.
          await new Promise((resolve) => setTimeout(resolve));
        }

        await getPathAndMakePDF(
          this.fyo.schemaMap[this.schemaName]?.label ?? this.schemaName,
          joinPrintPages(pages),
          this.templateDoc!.width ?? 21,
          this.templateDoc!.height ?? 29.7,
          shouldPrint
        );
        this.fyo.telemetry.log(Verb.Printed, this.schemaName);
      } catch (error) {
        await handleErrorWithDialog(error);
      } finally {
        if (runId === this.runId) {
          this.busy = false;
          this.current = null;
        }
      }
    },
    /** Throws rather than leaving a document out. */
    async render(name: string): Promise<string> {
      const doc = await this.fyo.doc.getDoc(this.schemaName, name);
      this.current = {
        values: await getPrintTemplatePropValues(doc),
        copies: getPrintCopyLabels(doc),
      };
      await this.$nextTick();
      // A second tick lets a render error reach the container and re-render.
      await this.$nextTick();

      const container = this.$refs.container as
        | {
            error: null | { message: string };
            $refs: { scaledContainer?: { $el: HTMLElement } };
          }
        | undefined;
      const html = container?.$refs.scaledContainer?.$el.children[0]?.innerHTML;
      if (!container || container.error || !html) {
        const reason = container?.error?.message ?? '';
        throw new Error(
          this
            .t`${name} could not be printed, so nothing was printed. ${reason}`
        );
      }

      return html;
    },
  },
});
</script>
