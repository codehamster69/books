<template>
  <div class="relative">
    <input
      :type="inputType"
      :class="[inputClasses, size === 'large' ? 'text-lg' : 'text-sm']"
      :value="value"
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
import { defineComponent } from 'vue';
import Base from '../Controls/Base.vue';

export default defineComponent({
  name: 'FloatingLabelInputBase',
  extends: Base,
});
</script>
