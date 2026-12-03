<template>
  <label class="block text-sm text-gray-600 dark:text-gray-400">
    {{ label }}
    <input
      ref="input"
      class="
        block
        w-full
        mt-1
        px-3
        h-8
        text-base
        rounded-md
        border
        bg-transparent
        text-gray-900
        dark:text-gray-25 dark:border-gray-800
        focus:outline-none focus:border-gray-500
        disabled:opacity-50
      "
      :type="type"
      :value="modelValue"
      :disabled="disabled"
      :autocomplete="autocomplete"
      v-bind="$attrs"
      @input="onInput"
    />
  </label>
</template>
<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'LabeledInput',
  inheritAttrs: false,
  props: {
    label: { type: String, required: true },
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' },
    disabled: Boolean,
    autocomplete: { type: String, default: 'off' },
  },
  emits: ['update:modelValue'],
  methods: {
    focus() {
      (this.$refs.input as HTMLInputElement | undefined)?.focus();
    },
    onInput(event: Event) {
      this.$emit('update:modelValue', (event.target as HTMLInputElement).value);
    },
  },
});
</script>
