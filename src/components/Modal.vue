<template>
  <!-- On body: outside any window-drag area or clipping parent -->
  <Teleport to="body">
    <Transition>
      <div
        v-if="openModal && isPageShown"
        class="backdrop z-20 flex justify-center items-center"
        @click="$emit('closemodal')"
      >
        <div
          class="
            bg-white
            dark:bg-gray-850
            rounded-xl
            shadow-2xl
            border
            dark:border-gray-800
            overflow-auto
            focus:outline-none
            inner
          "
          style="max-height: calc(100vh - 2rem); max-width: calc(100vw - 2rem)"
          v-bind="$attrs"
          ref="box"
          tabindex="-1"
          @click.stop
        >
          <slot></slot>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script lang="ts">
import { shortcutsKey } from 'src/utils/injectionKeys';
import { formShortcuts } from 'src/utils/shortcutRegistry';
import { defineComponent, inject } from 'vue';

export default defineComponent({
  // Attributes (class, style) go on the modal box, never on the backdrop
  inheritAttrs: false,
  props: {
    openModal: {
      default: false,
      type: Boolean,
    },
  },
  emits: ['closemodal'],
  setup() {
    const context = `Modal-` + Math.random().toString(36).slice(2, 6);
    return { shortcuts: inject(shortcutsKey), context };
  },
  data() {
    // Pages are kept alive when you leave them, but the box is on body:
    // without this it would stay open over the next page.
    return { isPageShown: true };
  },
  activated() {
    this.isPageShown = true;
    this.setEscape(this.openModal);
  },
  deactivated() {
    this.isPageShown = false;
    this.setEscape(false);
  },
  watch: {
    openModal: {
      immediate: true,
      handler(value: boolean) {
        this.setEscape(value);
        if (value) {
          // Move focus into the modal so Tab and screen readers stay in it
          void this.$nextTick(() => {
            const box = this.$refs.box as HTMLElement | undefined;
            if (!box || box.contains(document.activeElement)) {
              return;
            }
            const first = box.querySelector<HTMLElement>(
              'input:not([disabled]), textarea, select, button:not([disabled]), [tabindex]:not([tabindex="-1"])'
            );
            (first ?? box).focus({ preventScroll: true });
          });
        }
      },
    },
  },
  methods: {
    setEscape(isOpen: boolean) {
      if (!isOpen) {
        this.shortcuts?.delete(this.context);
        return;
      }
      this.shortcuts?.set(this.context, [formShortcuts.escape.code], () => {
        this.$emit('closemodal');
      });
    },
  },
  unmounted() {
    this.shortcuts?.delete(this.context);
  },
});
</script>
<style scoped>
.v-enter-active,
.v-leave-active {
  transition: opacity 140ms ease-out;
}

.inner {
  transition: transform 220ms var(--ease);
}

.v-enter-from,
.v-leave-to {
  opacity: 0;
}

.v-enter-from .inner,
.v-leave-to .inner {
  transform: translateY(14px) scale(0.97);
}

.v-enter-to .inner,
.v-leave-from .inner {
  transform: none;
}
</style>
