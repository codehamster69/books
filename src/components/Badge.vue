<template>
  <div
    class="
      inline-flex
      items-center
      gap-2
      truncate
      select-none
      font-medium
      text-sm
    "
    :class="colorClass"
  >
    <span class="dot" aria-hidden="true" />
    <span class="truncate"><slot></slot></span>
  </div>
</template>

<script>
import { getTextColorClass } from 'src/utils/colors';

export default {
  name: 'Badge',
  props: {
    color: {
      default: 'gray',
    },
  },
  computed: {
    colorClass() {
      return getTextColorClass(this.color);
    },
  },
};
</script>
