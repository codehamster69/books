<template>
  <div class="relative">
    <input
      :type="inputType"
      :class="[inputClasses, size === 'large' ? 'text-lg' : 'text-sm']"
      :value="round(value)"
      :max="isNumeric(df) ? df.maxvalue : undefined"
      :min="isNumeric(df) ? df.minvalue : undefined"
      :readonly="isReadOnly"
      :tabindex="isReadOnly ? '-1' : '0'"
      @blur="onBlur"
      class="
        block
        px-2.5
        pb-1.5
        pt-6
        w-full
        font-medium
        text-gray-900
        dark:text-gray-100
        field-box
        bg-transparent
        appearance-none
        focus:outline-none focus:ring-0
      "
    />
    <span class="absolute start-2.5 bottom-2 text-muted pointer-events-none">{{
      currency ? fyo.currencySymbols[currency] : undefined
    }}</span>
    <label
      class="
        absolute
        start-2.5
        top-1.5
        whitespace-nowrap
        font-medium
        text-sm text-muted
        pointer-events-none
      "
      >{{ df.label }}</label
    >
  </div>
</template>

<script lang="ts">
import FloatingLabelInputBase from './FloatingLabelInputBase.vue';
import { safeParsePesa } from 'utils/index';
import { isPesa } from 'fyo/utils';
import { fyo } from 'src/initFyo';
import { defineComponent } from 'vue';
import { Money } from 'pesa';

export default defineComponent({
  name: 'FloatingLabelCurrencyInput',
  extends: FloatingLabelInputBase,
  computed: {
    currency(): string | undefined {
      if (this.value) {
        return (this.value as Money).getCurrency();
      }
    },
  },
  methods: {
    round(v: unknown) {
      if (!isPesa(v)) {
        v = this.parse(v);
      }

      if (isPesa(v)) {
        return v.round();
      }

      return fyo.pesa(0).round();
    },
    parse(value: unknown): Money {
      return safeParsePesa(value, this.fyo);
    },
  },
});
</script>
