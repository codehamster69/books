<template>
  <Row
    :ratio="ratio"
    class="
      border border-line
      flex
      items-center
      mt-4
      px-2
      rounded-t-md
      text-gray-600
      dark:text-gray-400
      w-full
    "
  >
    <div
      v-for="df in tableFields"
      :key="df.fieldname"
      class="flex items-center px-2 py-2 text-lg"
      :class="{
        'ms-auto': isNumeric(df as Field),
      }"
      :style="{
        height: ``,
      }"
    >
      {{ df.label }}
    </div>
  </Row>

  <div
    class="overflow-y-auto custom-scroll custom-scroll-thumb2"
    style="height: calc(100vh - 18rem)"
  >
    <Row
      v-if="items"
      v-for="row in items as POSItem[]"
      :ratio="ratio"
      :border="true"
      class="
        border-b border-l border-r border-line
        flex
        group
        h-row-mid
        row-line
        border-line
        items-center
        justify-center
        px-2
        w-full
      "
      @click="handleChange(row)"
    >
      <FormControl
        v-for="df in tableFields"
        :key="df.fieldname"
        size="large"
        class=""
        :df="df"
        :value="(row as POSItem)[df.fieldname as keyof POSItem]"
        :readOnly="true"
      />
    </Row>
  </div>
</template>

<script lang="ts">
import FormControl from 'src/components/Controls/FormControl.vue';
import Row from 'src/components/Row.vue';
import { isNumeric } from 'src/utils';
import { defineComponent } from 'vue';
import { Field } from 'schemas/types';
import { POSItem } from '../types';

export default defineComponent({
  name: 'ItemsTable',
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
  computed: {
    ratio() {
      return [2, 1.3, 0.6, 0.7];
    },
    tableFields() {
      const fields = [
        {
          fieldname: 'name',
          fieldtype: 'Data',
          label: this.t`Item`,
          placeholder: this.t`Item`,
          readOnly: true,
        },
        {
          fieldname: 'rate',
          label: this.t`Rate`,
          placeholder: this.t`Rate`,
          fieldtype: 'Currency',
          readOnly: true,
        },
        {
          fieldname: 'unit',
          label: this.t`Unit`,
          placeholder: this.t`Unit`,
          fieldtype: 'Data',
          target: 'UOM',
          readOnly: true,
        },
      ] as Field[];

      fields.splice(2, 0, {
        fieldname: 'availableQty',
        label: this.t`Qty`,
        placeholder: this.t`Available Qty`,
        fieldtype: 'Float',
        readOnly: true,
      });

      return fields;
    },
  },
  methods: {
    handleChange(value: POSItem) {
      this.$emit('addItem', value);
      this.$emit('updateValues');
    },
    isNumeric,
  },
});
</script>
