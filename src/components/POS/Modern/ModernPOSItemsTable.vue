<template>
  <div class="flex gap-2">
    <div
      v-for="(columnItems, index) in columns"
      :key="index"
      class="flex-1 min-w-0 overflow-y-auto custom-scroll custom-scroll-thumb2"
      style="height: calc(100vh - 15rem)"
    >
      <Row
        :ratio="ratio"
        class="
          mt-2
          px-2
          w-full
          flex
          items-center
          border
          rounded-t-md
          text-gray-600
          border-line
          dark:text-gray-400
        "
      >
        <div
          v-for="df in tableFields"
          :key="df.fieldname"
          class="flex items-center p-2 text-lg"
          :class="{
        'ms-auto': isNumeric(df as Field),
      }"
        >
          {{ df.label }}
        </div>
      </Row>

      <Row
        v-for="row in columnItems as POSItem[]"
        :key="row.id"
        :ratio="ratio"
        :border="true"
        class="
          px-2
          w-full
          border
          flex
          items-center
          justify-center
          group
          h-row-mid
          row-line
          border-line
        "
        @click="handleChange(row)"
      >
        <FormControl
          v-for="df in tableFields"
          :key="df.fieldname"
          size="large"
          :df="df"
          :value="(row as POSItem)[df.fieldname as keyof POSItem]"
          :readOnly="true"
        />
      </Row>
    </div>
  </div>
</template>

<script lang="ts">
import FormControl from 'src/components/Controls/FormControl.vue';
import Row from 'src/components/Row.vue';
import { isNumeric } from 'src/utils';
import { t } from 'fyo';
import { defineComponent } from 'vue';
import { Field } from 'schemas/types';
import { POSItem } from '../types';

// Below this the names and rates of two lists side by side are cut off.
const TWO_LISTS_MIN_WIDTH = 1500;

export default defineComponent({
  name: 'ModernPOSItemsTable',
  components: { FormControl, Row },
  emits: ['addItem', 'updateValues'],
  props: {
    items: Array,
    itemQtyMap: Object,
    itemVisibility: {
      type: String,
      default: 'Inventory Items',
    },
  },
  data() {
    return { isWide: window.innerWidth >= TWO_LISTS_MIN_WIDTH };
  },
  computed: {
    ratio() {
      return [2, 1.3, 0.6, 0.7];
    },
    tableFields() {
      const fields = [
        {
          fieldname: 'name',
          fieldtype: 'Data',
          label: t`Item`,
          placeholder: this.t`Item`,
          readOnly: true,
        },
        {
          fieldname: 'rate',
          label: t`Rate`,
          placeholder: this.t`Rate`,
          fieldtype: 'Currency',
          readOnly: true,
        },
        {
          fieldname: 'unit',
          label: t`Unit`,
          placeholder: this.t`Unit`,
          fieldtype: 'Data',
          target: 'UOM',
          readOnly: true,
        },
      ] as Field[];

      fields.splice(2, 0, {
        fieldname: 'availableQty',
        label: t`Qty`,
        placeholder: this.t`Available Qty`,
        fieldtype: 'Float',
        readOnly: true,
      });

      return fields;
    },
    columns() {
      const items = this.items ?? [];
      if (!this.isWide) {
        return [items];
      }

      const half = Math.ceil(items.length / 2);
      return [items.slice(0, half), items.slice(half)];
    },
  },
  mounted() {
    window.addEventListener('resize', this.setIsWide);
  },
  unmounted() {
    window.removeEventListener('resize', this.setIsWide);
  },
  methods: {
    setIsWide() {
      this.isWide = window.innerWidth >= TWO_LISTS_MIN_WIDTH;
    },
    handleChange(value: POSItem) {
      this.$emit('addItem', value);
      this.$emit('updateValues');
    },
    isNumeric,
  },
});
</script>
