<template>
  <div class="flex items-center truncate" :class="cellClass">
    <span v-if="!customRenderer" class="truncate" :title="fullValue">{{
      columnValue
    }}</span>
    <component :is="(customRenderer as {})" v-else />
  </div>
</template>
<script lang="ts">
import { ColumnConfig, RenderData } from 'fyo/model/types';
import { Field } from 'schemas/types';
import { fyo } from 'src/initFyo';
import { isNumeric } from 'src/utils';
import { defineComponent, PropType } from 'vue';

type Column = ColumnConfig | Field;

function isField(column: ColumnConfig | Field): column is Field {
  if ((column as ColumnConfig).display || (column as ColumnConfig).render) {
    return false;
  }

  return true;
}

export default defineComponent({
  name: 'ListCell',
  props: {
    row: { type: Object as PropType<RenderData>, required: true },
    column: { type: Object as PropType<Column>, required: true },
  },
  emits: ['status-found'],
  computed: {
    columnValue(): string {
      const column = this.column;
      const value = this.row[this.column.fieldname];

      if (isField(column)) {
        // The time of day does not fit; it is in the tooltip
        if (column.fieldtype === 'Datetime' && value instanceof Date) {
          return fyo.format(value, 'Date');
        }

        return fyo.format(value, column);
      }

      return column.display?.(value, fyo) ?? '';
    },
    fullValue(): string | undefined {
      const value = this.row[this.column.fieldname];
      const hasTime =
        this.column.fieldtype === 'Datetime' &&
        value instanceof Date &&
        (value.getHours() || value.getMinutes());
      return hasTime ? fyo.format(value, 'Datetime') : undefined;
    },
    customRenderer() {
      const { render } = this.column as ColumnConfig;

      if (!render) {
        return;
      }

      return render(this.row);
    },
    cellClass() {
      return isNumeric(this.column.fieldtype) ? 'justify-end' : '';
    },
  },
  mounted() {
    const { render } = this.column as ColumnConfig;
    if (render) {
      const result = render(this.row) as {
        template: string;
        metadata?: { status: string; color: string; label: string };
      };

      if (result?.metadata) {
        this.$emit('status-found', {
          rowId: this.row.name || this.row.id,
          fieldname: this.column.fieldname,
          status: result.metadata.status,
          label: result.metadata.label,
        });
      }
    }
  },
});
</script>
