<template>
  <div
    class="py-2 h-full flex justify-between flex-col dark:bg-gray-890 relative"
    :class="{
      'window-drag': platform !== 'Windows',
    }"
  >
    <div class="flex flex-col min-h-0 flex-1">
      <!-- Company name -->
      <div
        class="
          px-4
          flex flex-row
          items-center
          justify-between
          mb-4
          flex-shrink-0
        "
        :class="
          platform === 'Mac' && languageDirection === 'ltr' ? 'mt-10' : 'mt-2'
        "
      >
        <h6
          data-testid="company-name"
          class="
            text-lg
            font-semibold
            dark:text-gray-25
            whitespace-nowrap
            overflow-auto
            no-scrollbar
            select-none
          "
        >
          {{ companyName }}
        </h6>
        <button
          class="
            btn
            text-muted
            window-no-drag
            flex flex-shrink-0
            items-center
            h-8
            px-2
            -me-2
          "
          data-testid="hide-sidebar"
          :title="t`Hide menu`"
          :aria-label="t`Hide menu`"
          @click="() => toggleSidebar(false)"
        >
          <feather-icon name="sidebar" class="w-4 h-4 rtl-rotate-180" />
        </button>
      </div>

      <!-- Sidebar Items: scroll on their own so the footer stays in view -->
      <nav
        data-testid="sidebar-items"
        class="window-no-drag flex-1 min-h-0 overflow-y-auto custom-scroll"
      >
        <div v-for="group in groups" :key="group.label">
          <button
            class="row-line w-full px-4 flex items-center gap-3 h-10 text-lg"
            :class="
              isGroupActive(group)
                ? group.items
                  ? 'font-semibold dark:text-gray-25'
                  : 'is-active text-accent font-semibold'
                : 'text-gray-700 dark:text-gray-300'
            "
            :aria-expanded="group.items ? !!isGroupActive(group) : undefined"
            @click="routeToSidebarItem(group)"
          >
            <feather-icon
              :name="groupIcons[group.name] ?? 'circle'"
              class="flex-shrink-0 w-5 h-5"
              :class="isGroupActive(group) ? 'text-accent' : ''"
            />
            <span class="truncate">{{ group.label }}</span>
            <feather-icon
              v-if="group.items"
              name="chevron-down"
              class="chevron ms-auto w-4 h-4 text-muted"
              :class="isGroupActive(group) ? '' : 'chevron-closed'"
            />
          </button>

          <!-- Expanded Group -->
          <div v-if="group.items && isGroupActive(group)" class="rise mb-2">
            <button
              v-for="item in group.items"
              :key="item.label"
              class="
                row-line
                w-full
                text-base text-start
                h-9
                ps-12
                pe-2
                block
                truncate
              "
              :class="
                isItemActive(item)
                  ? 'is-active text-accent font-semibold'
                  : 'text-gray-700 dark:text-gray-400'
              "
              @click="routeToSidebarItem(item)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
      </nav>
    </div>

    <!-- Report Issue and DB Switcher -->
    <div class="window-no-drag flex flex-col py-2 px-4 flex-shrink-0">
      <div
        v-if="user"
        class="relative border border-line rounded-lg px-2 py-1 text-sm"
        data-testid="session-user"
      >
        <button
          class="w-full text-start text-gray-800 dark:text-gray-200"
          data-testid="session-menu"
          @click="showUserMenu = !showUserMenu"
        >
          <p class="font-medium truncate">{{ user.displayName }}</p>
          <p class="text-xs text-gray-600 dark:text-gray-500">
            {{ user.role }}
          </p>
        </button>
        <div
          v-if="showUserMenu"
          class="
            absolute
            bottom-full
            start-0
            end-0
            mb-1
            border
            dark:border-gray-800
            rounded
            bg-white
            dark:bg-gray-850
            py-1
            z-10
          "
        >
          <button
            class="
              row-line
              block
              w-full
              text-start
              px-3
              py-2
              dark:text-gray-200
            "
            data-testid="change-password"
            @click="openChangePassword"
          >
            {{ t`Change password` }}
          </button>
          <button
            class="
              row-line
              block
              w-full
              text-start
              px-3
              py-2
              dark:text-gray-200
            "
            data-testid="sign-out"
            @click="signOut"
          >
            {{ t`Sign out` }}
          </button>
        </div>
      </div>

      <button class="footer-link" @click="openDocumentation">
        <feather-icon name="help-circle" class="h-4 w-4 flex-shrink-0" />
        <p>
          {{ t`Help` }}
        </p>
      </button>

      <button class="footer-link" @click="viewShortcuts = true">
        <feather-icon name="command" class="h-4 w-4 flex-shrink-0" />
        <p>{{ t`Shortcuts` }}</p>
      </button>

      <button
        data-testid="change-db"
        class="footer-link"
        @click="$emit('change-db-file')"
      >
        <feather-icon name="database" class="h-4 w-4 flex-shrink-0" />
        <p>{{ t`Switch Company` }}</p>
      </button>

      <button class="footer-link" @click="() => reportIssue()">
        <feather-icon name="flag" class="h-4 w-4 flex-shrink-0" />
        <p>
          {{ t`Report a Problem` }}
        </p>
      </button>

      <button
        class="footer-link"
        data-testid="about"
        @click="about.open = true"
      >
        <feather-icon name="info" class="h-4 w-4 flex-shrink-0" />
        <p>{{ t`About` }}</p>
        <p class="ms-auto" data-testid="app-version">{{ appVersion }}</p>
      </button>

      <p
        v-if="showDevMode"
        class="text-xs text-gray-500 select-none cursor-pointer"
        @click="showDevMode = false"
        title="Open dev tools with Ctrl+Shift+I"
      >
        dev mode
      </p>
    </div>

    <ChangePasswordModal
      :open="showChangePassword"
      @close="showChangePassword = false"
    />

    <Modal :open-modal="viewShortcuts" @closemodal="viewShortcuts = false">
      <ShortcutsHelper class="w-form" />
    </Modal>
  </div>
</template>
<script lang="ts">
import { reportIssue } from 'src/errorHandling';
import { fyo } from 'src/initFyo';
import { languageDirectionKey, shortcutsKey } from 'src/utils/injectionKeys';
import {
  canOpenPointOfSale,
  showRetailFeatures,
} from 'src/utils/retailFeatures';
import { getSidebarConfig } from 'src/utils/sidebarConfig';
import { about } from 'src/utils/refs';
import { SidebarConfig, SidebarItem, SidebarRoot } from 'src/utils/types';
import { voucherShortcuts, VoucherShortcut } from 'src/utils/shortcutRegistry';
import { getFormRoute, routeTo, toggleSidebar } from 'src/utils/ui';
import { DOCS_URL } from 'utils/brand';
import { defineComponent, inject } from 'vue';
import router from '../router';
import { session } from 'src/utils/session';
import ChangePasswordModal from './ChangePasswordModal.vue';
import Modal from './Modal.vue';
import ShortcutsHelper from './ShortcutsHelper.vue';

const COMPONENT_NAME = 'Sidebar';
const groupIcons: Record<string, string> = {
  'get-started': 'check-circle',
  dashboard: 'home',
  sales: 'file-text',
  purchases: 'shopping-bag',
  'common-entries': 'users',
  reports: 'bar-chart-2',
  'quick-entry': 'mic',
  inventory: 'package',
  pos: 'shopping-cart',
  gst: 'send',
  tds: 'percent',
  payroll: 'credit-card',
  setup: 'settings',
};
const RETAIL_SETTINGS_EVENTS = [
  'sync:AccountingSettings',
  'sync:InventorySettings',
];

export default defineComponent({
  components: {
    ChangePasswordModal,
    Modal,
    ShortcutsHelper,
  },
  props: {
    darkMode: { type: Boolean, default: false },
  },
  emits: ['change-db-file', 'toggle-darkmode', 'sign-out'],
  setup() {
    return {
      languageDirection: inject(languageDirectionKey),
      shortcuts: inject(shortcutsKey),
      groupIcons,
      about,
    };
  },
  data() {
    return {
      companyName: '',
      groups: [],
      retailVisible: false,
      posVisible: false,
      viewShortcuts: false,
      activeGroup: null,
      showDevMode: false,
      showUserMenu: false,
      showChangePassword: false,
    } as {
      companyName: string;
      groups: SidebarConfig;
      retailVisible: boolean;
      posVisible: boolean;
      viewShortcuts: boolean;
      activeGroup: null | SidebarRoot;
      showDevMode: boolean;
      showUserMenu: boolean;
      showChangePassword: boolean;
    };
  },
  computed: {
    user() {
      return session.hasUsers ? session.user : null;
    },
    appVersion() {
      return fyo.store.appVersion;
    },
  },
  async mounted() {
    const { companyName } = await fyo.doc.getDoc('AccountingSettings');
    this.companyName = companyName as string;
    this.groups = getSidebarConfig();
    this.retailVisible = showRetailFeatures(fyo);
    this.posVisible = canOpenPointOfSale(fyo);
    for (const event of RETAIL_SETTINGS_EVENTS) {
      fyo.doc.observer.on(event, this.updateRetailVisibility);
    }

    this.setActiveGroup();
    router.afterEach(() => {
      this.setActiveGroup();
    });

    this.shortcuts?.shift.set(COMPONENT_NAME, ['KeyH'], () => {
      if (document.body === document.activeElement) {
        this.toggleSidebar();
      }
    });
    this.shortcuts?.set(COMPONENT_NAME, ['F1'], () => this.openDocumentation());
    for (const voucher of voucherShortcuts) {
      const shortcuts = voucher.ctrl ? this.shortcuts?.ctrl : this.shortcuts;
      shortcuts?.set(COMPONENT_NAME, [voucher.code], () =>
        this.openVoucher(voucher)
      );
    }

    this.showDevMode = this.fyo.store.isDevelopment;
  },
  unmounted() {
    for (const event of RETAIL_SETTINGS_EVENTS) {
      fyo.doc.observer.off(event, this.updateRetailVisibility);
    }
    this.shortcuts?.delete(COMPONENT_NAME);
  },
  methods: {
    routeTo,
    async openVoucher(voucher: VoucherShortcut) {
      const doc = fyo.doc.getNewDoc(voucher.schemaName, voucher.initData);
      await routeTo(getFormRoute(voucher.schemaName, doc.name!));
    },
    reportIssue,
    toggleSidebar,
    openChangePassword() {
      this.showUserMenu = false;
      this.showChangePassword = true;
    },
    signOut() {
      this.showUserMenu = false;
      this.$emit('sign-out');
    },
    openDocumentation() {
      ipc.openLink(DOCS_URL);
    },
    updateRetailVisibility() {
      const retailVisible = showRetailFeatures(fyo);
      const posVisible = canOpenPointOfSale(fyo);
      if (
        this.retailVisible === retailVisible &&
        this.posVisible === posVisible
      ) {
        return;
      }

      this.retailVisible = retailVisible;
      this.posVisible = posVisible;
      this.groups = getSidebarConfig();
      this.activeGroup = null;
      this.setActiveGroup();
    },
    setActiveGroup() {
      const { fullPath } = this.$router.currentRoute.value;
      const fallBackGroup = this.activeGroup;
      this.activeGroup =
        this.groups.find((g) => {
          if (fullPath.startsWith(g.route) && g.route !== '/') {
            return true;
          }

          if (g.route === fullPath) {
            return true;
          }

          if (g.items) {
            let activeItem = g.items.filter(
              ({ route }) => route === fullPath || fullPath.startsWith(route)
            );

            if (activeItem.length) {
              return true;
            }
          }
        }) ??
        fallBackGroup ??
        this.groups[0];
    },
    isItemActive(item: SidebarItem) {
      const { path: currentRoute, params } = this.$route;
      const routeMatch = currentRoute === item.route;

      const schemaNameMatch =
        item.schemaName && params.schemaName === item.schemaName;

      const isMatch = routeMatch || schemaNameMatch;
      if (params.name && item.schemaName && !isMatch) {
        return currentRoute.includes(`${item.schemaName}/${params.name}`);
      }

      return isMatch;
    },
    isGroupActive(group: SidebarRoot) {
      return this.activeGroup && group.label === this.activeGroup.label;
    },
    routeToSidebarItem(item: SidebarItem | SidebarRoot) {
      routeTo(this.getPath(item));
    },
    getPath(item: SidebarItem | SidebarRoot) {
      const { route: path, filters } = item;
      if (!filters) {
        return path;
      }

      return { path, query: { filters: JSON.stringify(filters) } };
    },
  },
});
</script>
<style scoped>
.chevron {
  transition: transform 200ms var(--ease);
}
.chevron-closed {
  transform: rotate(-90deg);
}
[dir='rtl'] .chevron-closed {
  transform: rotate(90deg);
}
.footer-link {
  @apply flex items-center gap-2 h-8 text-sm;
  color: var(--muted);
  transition: color 120ms ease-out;
}
.footer-link:hover {
  color: var(--accent);
}
</style>
