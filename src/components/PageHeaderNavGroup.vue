<template>
  <div class="flex items-center gap-1">
    <SearchBar />
    <!-- Back Button -->
    <button
      ref="backlink"
      class="btn nav-link"
      :disabled="!historyState.back"
      :title="t`Go back`"
      :aria-label="t`Go back`"
      @click="$router.back()"
    >
      <feather-icon name="arrow-left" class="w-4 h-4 rtl-rotate-180" />
    </button>
    <!-- Forward Button -->
    <button
      v-if="historyState.forward"
      class="btn nav-link"
      :title="t`Go forward`"
      :aria-label="t`Go forward`"
      @click="$router.forward()"
    >
      <feather-icon name="arrow-right" class="w-4 h-4 rtl-rotate-180" />
    </button>
  </div>
</template>
<script lang="ts">
import { shortcutsKey } from 'src/utils/injectionKeys';
import { ref, inject } from 'vue';
import { defineComponent } from 'vue';
import SearchBar from './SearchBar.vue';
import { historyState } from 'src/utils/refs';

const COMPONENT_NAME = 'PageHeaderNavGroup';

export default defineComponent({
  components: { SearchBar },
  setup() {
    return {
      historyState,
      backlink: ref<HTMLButtonElement | null>(null),
      shortcuts: inject(shortcutsKey),
    };
  },
  computed: {
    hasBack() {
      return !!history.back;
    },
    hasForward() {
      return !!history.forward;
    },
  },
  activated() {
    this.shortcuts?.shift.set(COMPONENT_NAME, ['Backspace'], () => {
      this.backlink?.click();
    });
    // @ts-ignore
    window.ng = this;
  },
  deactivated() {
    this.shortcuts?.delete(COMPONENT_NAME);
  },
});
</script>

<style scoped>
.nav-link {
  @apply flex items-center h-8 px-2;
}
.nav-link:disabled {
  opacity: 0.3;
  pointer-events: none;
}
</style>
