<script setup lang="ts">
import { shortcutsKey } from 'src/utils/injectionKeys';
import { historyState, showSidebar } from 'src/utils/refs';
import { formShortcuts } from 'src/utils/shortcutRegistry';
import { toggleSidebar } from 'src/utils/ui';
import { inject, onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';

const shortcuts = inject(shortcutsKey);
const router = useRouter();
const context = Symbol('Desk');

shortcuts?.set(context, [formShortcuts.escape.code], () => {
  if (historyState.back) {
    router.back();
  }
});
onBeforeUnmount(() => shortcuts?.delete(context));

/*
 * Hide the sidebar in narrow windows (tiling window managers, split view) so
 * the page keeps its width, and bring it back when the window widens again,
 * unless the user toggled it in between.
 */
const NARROW = 900;
let autoHidden = false;
function fitSidebar() {
  const narrow = window.innerWidth < NARROW;
  if (narrow && showSidebar.value) {
    toggleSidebar(false);
    autoHidden = true;
  } else if (!narrow && autoHidden && !showSidebar.value) {
    toggleSidebar(true);
    autoHidden = false;
  } else if (!narrow) {
    autoHidden = false;
  }
}
onMounted(() => {
  fitSidebar();
  window.addEventListener('resize', fitSidebar);
});
onBeforeUnmount(() => window.removeEventListener('resize', fitSidebar));
</script>
<template>
  <div class="flex overflow-hidden">
    <Transition name="sidebar">
      <!-- eslint-disable vue/require-explicit-emits -->
      <Sidebar
        v-show="showSidebar"
        class="
          flex-shrink-0
          border-e
          dark:border-gray-800
          whitespace-nowrap
          w-sidebar
        "
        :dark-mode="darkMode"
        @change-db-file="$emit('change-db-file')"
        @sign-out="$emit('sign-out')"
      />
    </Transition>

    <div
      class="
        flex flex-1
        overflow-y-hidden
        custom-scroll custom-scroll-thumb1
        bg-white
        dark:bg-gray-875
      "
    >
      <router-view v-slot="{ Component }">
        <keep-alive>
          <component
            :is="Component"
            :key="$route.path"
            :dark-mode="darkMode"
            class="flex-1"
          />
        </keep-alive>
      </router-view>

      <router-view v-slot="{ Component, route }" name="edit">
        <Transition name="quickedit">
          <div v-if="route?.query?.edit">
            <component
              :is="Component"
              :key="route.query.schemaName + route.query.name"
              :dark-mode="darkMode"
            />
          </div>
        </Transition>
      </router-view>
    </div>

    <!-- Show Sidebar Button -->
    <button
      v-show="!showSidebar"
      class="
        absolute
        bottom-0
        start-0
        text-gray-600
        dark:text-gray-400
        hover:bg-gray-100
        dark:hover:bg-gray-900
        rounded
        rtl-rotate-180
        p-1
        m-4
        opacity-60
        hover:opacity-100 hover:shadow-md
      "
      :title="t`Show sidebar`"
      @click="() => toggleSidebar()"
    >
      <feather-icon name="chevrons-right" class="w-4 h-4" />
    </button>
  </div>
</template>
<script lang="ts">
import { defineComponent } from 'vue';
import Sidebar from '../components/Sidebar.vue';
export default defineComponent({
  name: 'Desk',
  components: {
    Sidebar,
  },
  props: {
    darkMode: { type: Boolean, default: false },
  },
  emits: ['change-db-file', 'sign-out'],
});
</script>

<style scoped>
.sidebar-enter-from,
.sidebar-leave-to {
  opacity: 0;
  transform: translateX(calc(-1 * var(--w-sidebar)));
  width: 0px;
}
[dir='rtl'] .sidebar-leave-to {
  opacity: 0;
  transform: translateX(calc(1 * var(--w-sidebar)));
  width: 0px;
}

.sidebar-enter-to,
.sidebar-leave-from {
  opacity: 1;
  transform: translateX(0px);
  width: var(--w-sidebar);
}

.sidebar-enter-active,
.sidebar-leave-active {
  transition: all 150ms ease-out;
}
</style>
