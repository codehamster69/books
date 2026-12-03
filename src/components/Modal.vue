<template>
  <!-- On body: outside any window-drag area or clipping parent -->
  <Teleport to="body">
    <Transition>
      <div
        v-if="openModal"
        class="backdrop z-20 flex justify-center items-center"
        @click="$emit('closemodal')"
      >
        <div
          class="
            bg-white
            dark:bg-gray-850
            rounded-lg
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
  watch: {
    openModal: {
      immediate: true,
      handler(value: boolean) {
        if (value) {
          this.shortcuts?.set(this.context, [formShortcuts.escape.code], () => {
            this.$emit('closemodal');
          });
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
        } else {
          this.shortcuts?.delete(this.context);
        }
      },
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
  transition: all 100ms ease-out;
}

.inner {
  transition: all 150ms ease-out;
}

.v-enter-from,
.v-leave-to {
  opacity: 0;
}

.v-enter-from .inner,
.v-leave-to .inner {
  transform: translateY(-50px);
}

.v-enter-to .inner,
.v-leave-from .inner {
  transform: translateY(0px);
}
</style>
