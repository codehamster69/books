<template>
  <span class="figure">
    <!-- Holds the final width, so nothing moves while the number counts up -->
    <span class="invisible" aria-hidden="true">{{ format(value) }}</span>
    <span>{{ format(shown) }}</span>
  </span>
</template>
<script lang="ts">
import { fyo } from 'src/initFyo';
import { defineComponent } from 'vue';

const DURATION = 700;

/** An amount that counts up to its value when it first appears or changes. */
export default defineComponent({
  name: 'MoneyFigure',
  props: { value: { type: Number, required: true } },
  data() {
    return { shown: this.value, frame: 0 };
  },
  watch: {
    value(to: number, from: number) {
      this.count(from, to);
    },
  },
  mounted() {
    this.count(0, this.value);
  },
  unmounted() {
    cancelAnimationFrame(this.frame);
  },
  methods: {
    format(value: number) {
      return fyo.format(value, 'Currency');
    },
    count(from: number, to: number) {
      cancelAnimationFrame(this.frame);
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.shown = to;
        return;
      }

      const start = performance.now();
      const step = (now: number) => {
        const progress = Math.min(Math.max((now - start) / DURATION, 0), 1);
        if (progress === 1) {
          this.shown = to;
          return;
        }

        const eased = 1 - Math.pow(1 - progress, 4);
        this.shown = Math.round(from + (to - from) * eased);
        this.frame = requestAnimationFrame(step);
      };
      this.shown = from;
      this.frame = requestAnimationFrame(step);
    },
  },
});
</script>
<style scoped>
.figure {
  display: inline-grid;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.figure > span {
  grid-area: 1 / 1;
  text-align: end;
}
</style>
