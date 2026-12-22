<template>
  <div v-if="tableFields?.length">
    <div v-if="showLabel" class="text-muted text-sm mb-1">
      {{ df.label }}
    </div>

    <div :class="border ? 'border border-line rounded-xl' : ''">
      <!-- Title Row -->
      <Row
        :ratio="ratio"
        class="
          border-b border-line
          px-2
          text-gray-600
          dark:text-gray-400
          w-full
          flex
          items-center
        "
      >
        <div class="flex items-center ps-2">#</div>
        <div
          v-for="df in tableFields"
          :key="df.fieldname"
          class="flex px-2 h-row-mid"
          :class="[
            df.sub_label
              ? 'flex-col items-center text-center'
              : isNumeric(df)
              ? 'ms-auto items-center'
              : 'items-center',
          ]"
        >
          <span>{{ df.label }}</span>
          <p v-if="df.sub_label" class="text-xs">
            {{ df.sub_label }}
          </p>
        </div>
      </Row>

      <!-- Data Rows -->
      <div
        v-if="value"
        ref="rows"
        class="overflow-auto custom-scroll custom-scroll-thumb1"
        :style="{ 'max-height': maxHeight }"
        data-form-keyboard
        @keydown="onRowsKeydown"
      >
        <TableRow
          v-for="(row, idx) of value"
          ref="table-row"
          :key="row.name"
          :class="idx < value.length - 1 ? 'border-b border-line' : ''"
          v-bind="{ row, tableFields, size, ratio, isNumeric }"
          :read-only="isReadOnly"
          :can-edit-row="canEditRow"
          @remove="removeRow(row)"
          @change="(field, value) => $emit('row-change', field, value, df)"
        />
      </div>

      <!-- Add Row and Row Count -->
      <Row
        v-if="!isReadOnly"
        :ratio="ratio"
        class="
          text-accent
          cursor-pointer
          px-2
          w-full
          h-row-mid
          flex
          items-center
          focus:outline-none focus:ring-1 focus:ring-brand-600
        "
        :class="value.length > 0 ? 'border-t border-line' : ''"
        tabindex="0"
        @click="addRow"
        @keydown.enter="addRow"
      >
        <div class="flex items-center ps-1">
          <feather-icon name="plus" class="w-4 h-4" />
        </div>
        <div
          class="flex justify-between px-2"
          :style="`grid-column: 2 / ${ratio.length + 1}`"
        >
          <p>
            {{ t`Add Row` }}
          </p>
          <p
            v-if="
              value &&
              maxRowsBeforeOverflow &&
              value.length > maxRowsBeforeOverflow
            "
            class="text-end px-2"
          >
            {{ t`${value.length} rows` }}
          </p>
        </div>
      </Row>
    </div>
  </div>
</template>

<script>
import Row from 'src/components/Row.vue';
import { fyo } from 'src/initFyo';
import { getEditableFormFields, moveFormFocus } from 'src/utils/formKeyboard';
import { nextTick } from 'vue';
import Base from './Base.vue';
import TableRow from './TableRow.vue';

export default {
  name: 'Table',
  components: {
    Row,
    TableRow,
  },
  extends: Base,
  props: {
    value: { type: Array, default: () => [] },
    showHeader: {
      type: Boolean,
      default: true,
    },
    maxRowsBeforeOverflow: {
      type: Number,
      default: 3,
    },
    border: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['editrow', 'row-change'],
  data() {
    return { maxHeight: '', addingRow: false };
  },
  computed: {
    height() {
      if (this.size === 'small') {
      }
      return 2;
    },
    canEditRow() {
      return this.df.edit;
    },
    ratio() {
      // Names are longer than figures, so the first column gets more room
      const hasLongFirst =
        this.tableFields.length > 3 &&
        this.tableFields[0]?.fieldtype === 'Link';
      const ratio = [0.3].concat(
        this.tableFields.map((_, i) => (i === 0 && hasLongFirst ? 1.8 : 1))
      );

      if (this.canEditRow) {
        return ratio.concat(0.3);
      }

      return ratio;
    },
    tableFields() {
      const showCostCenter =
        !!fyo.singles.AccountingSettings?.enableCostCenters;
      const fields = (fyo.schemaMap[this.df.target].tableFields ?? []).filter(
        (fieldname) => fieldname !== 'costCenter' || showCostCenter
      );
      return fields.map((fieldname) => fyo.getField(this.df.target, fieldname));
    },
  },
  watch: {
    value() {
      this.setMaxHeight();
    },
  },
  mounted() {
    if (fyo.store.isDevelopment) {
      window.tab = this;
    }
  },
  activated() {
    this.setMaxHeight();
  },

  methods: {
    focus() {},
    async onRowsKeydown(event) {
      const rows = Array.from(event.currentTarget.children);
      const target = moveFormFocus(event, rows, !this.isReadOnly);
      if (target === 'add-row') {
        event.target.blur();
        await this.addRow();
      }
    },
    async addRow() {
      if (this.isReadOnly || this.addingRow) {
        return;
      }

      this.addingRow = true;
      try {
        await this.doc.append(this.df.fieldname);
        await nextTick();
        this.triggerChange(this.value);
        await nextTick();
        const row = this.$refs.rows?.lastElementChild;
        if (row) {
          row.scrollIntoView({ block: 'nearest' });
          getEditableFormFields(row)[0]?.focus();
        }
      } finally {
        this.addingRow = false;
      }
    },
    removeRow(row) {
      this.doc.remove(this.df.fieldname, row.idx).then((s) => {
        if (!s) {
          return;
        }
        this.triggerChange(this.value);
      });
    },

    setMaxHeight() {
      if (this.maxRowsBeforeOverflow === 0) {
        return (this.maxHeight = '');
      }

      const size = this?.value?.length ?? 0;
      if (size === 0) {
        return (this.maxHeight = '');
      }

      const rowHeight = this.$refs?.['table-row']?.[0]?.$el.offsetHeight;
      // Zero while the page is in the background, where nothing has a size
      if (!rowHeight) {
        return (this.maxHeight = '');
      }

      const maxHeight = rowHeight * Math.min(this.maxRowsBeforeOverflow, size);
      return (this.maxHeight = `${maxHeight}px`);
    },
  },
};
</script>
