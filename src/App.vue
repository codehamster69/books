<template>
  <div
    id="app"
    class="
      dark:bg-gray-900
      h-screen
      flex flex-col
      font-sans
      overflow-hidden
      antialiased
    "
    :dir="languageDirection"
    :language="language"
  >
    <WindowsTitleBar
      v-if="platform === 'Windows'"
      :db-path="dbPath"
      :company-name="companyName"
    />
    <button
      v-if="activeScreen === 'Desk' && licenceBanner"
      class="w-full px-4 py-1 text-sm text-start border-b dark:border-gray-800"
      :class="
        licenceReadOnly
          ? 'text-red-700 dark:text-red-400'
          : 'text-gray-700 dark:text-gray-300'
      "
      data-testid="licence-banner"
      @click="openLicenceSettings"
    >
      {{ licenceBanner }}
    </button>
    <!-- Main Contents -->
    <Desk
      v-if="activeScreen === 'Desk'"
      class="flex-1"
      :dark-mode="darkMode"
      @change-db-file="showDbSelector"
      @sign-out="signOut"
    />
    <DatabaseSelector
      v-if="activeScreen === 'DatabaseSelector'"
      ref="databaseSelector"
      @new-database="newDatabase"
      @file-selected="fileSelected"
    />
    <Login
      v-if="activeScreen === 'Login'"
      :db-path="loginPath"
      @login="loginComplete"
      @back="showDbSelector"
    />
    <SetupWizard
      v-if="activeScreen === 'SetupWizard'"
      @setup-complete="setupComplete"
      @setup-canceled="showDbSelector"
    />

    <dialog
      v-if="ledgerIntegrityDetails.length"
      open
      aria-labelledby="ledger-integrity-title"
      class="
        fixed
        inset-auto
        z-20
        m-0
        rounded-lg
        border border-orange-300
        bg-white
        p-4
        text-gray-900
        shadow-2xl
        dark:bg-gray-850 dark:text-gray-25
      "
      style="
        inset-block-end: 1.5rem;
        inset-inline-end: 1.5rem;
        width: min(32rem, calc(100% - 3rem));
      "
      @keydown.esc.stop="ledgerIntegrityDetails = []"
    >
      <div class="flex items-center gap-2">
        <FeatherIcon
          name="alert-triangle"
          class="h-6 w-6 text-orange-500"
          aria-hidden="true"
        />
        <h1 id="ledger-integrity-title" class="font-semibold">
          {{ t`Ledger integrity issues` }}
        </h1>
      </div>
      <ul
        class="my-4 space-y-2 overflow-y-auto break-words"
        style="max-height: 50vh"
        tabindex="0"
      >
        <li v-for="(line, index) in ledgerIntegrityDetails" :key="index">
          {{ line }}
        </li>
      </ul>
      <div class="flex justify-end">
        <Button @click="ledgerIntegrityDetails = []">{{ t`Okay` }}</Button>
      </div>
    </dialog>

    <AboutModal />

    <!-- Render target for toasts -->
    <div
      id="toast-container"
      class="absolute bottom-0 flex flex-col items-end mb-3 pe-6"
      style="width: 100%; pointer-events: none"
    ></div>
  </div>
</template>
<script lang="ts">
import { RTL_LANGUAGES } from 'fyo/utils/consts';
import { ModelNameEnum } from 'models/types';
import { PRODUCT_NAME } from 'utils/brand';
import { systemLanguageRef } from 'src/utils/refs';
import { defineComponent, provide, ref, Ref } from 'vue';
import AboutModal from './components/AboutModal.vue';
import Button from './components/Button.vue';
import FeatherIcon from './components/FeatherIcon.vue';
import WindowsTitleBar from './components/WindowsTitleBar.vue';
import { handleErrorWithDialog, LAN_SESSION_LOST } from './errorHandling';
import { fyo } from './initFyo';
import DatabaseSelector from './pages/DatabaseSelector.vue';
import Desk from './pages/Desk.vue';
import Login from './pages/Login.vue';
import SetupWizard from './pages/SetupWizard/SetupWizard.vue';
import setupInstance from './setup/setupInstance';
import { SetupWizardOptions } from './setup/types';
import './styles/index.css';
import { connectToDatabase, dbErrorActionSymbols } from './utils/db';
import { initializeInstance } from './utils/initialization';
import * as injectionKeys from './utils/injectionKeys';
import { makeRecurringVouchers } from './utils/recurring';
import { remindAboutOffsite } from './utils/offsite';
import { can, clearSession, setSession } from './utils/session';
import { licence, licenceSummary, refreshLicence } from './utils/licence';
import { showDialog, showToast } from './utils/interactive';
import { setLanguageMap } from './utils/language';
import { updateConfigFiles } from './utils/misc';
import { updatePrintTemplates } from './utils/printTemplates';
import { Search } from './utils/search';
import { Shortcuts } from './utils/shortcuts';
import { routeTo } from './utils/ui';
import { useKeys } from './utils/vueUtils';
import { setDarkMode } from 'src/utils/theme';

enum Screen {
  Desk = 'Desk',
  DatabaseSelector = 'DatabaseSelector',
  SetupWizard = 'SetupWizard',
  Login = 'Login',
}

export default defineComponent({
  name: 'App',
  components: {
    AboutModal,
    Button,
    Desk,
    SetupWizard,
    DatabaseSelector,
    Login,
    FeatherIcon,
    WindowsTitleBar,
  },
  setup() {
    const keys = useKeys();
    const searcher: Ref<null | Search> = ref(null);
    const shortcuts = new Shortcuts(keys);
    const languageDirection = ref(
      getLanguageDirection(systemLanguageRef.value)
    );

    provide(injectionKeys.keysKey, keys);
    provide(injectionKeys.searcherKey, searcher);
    provide(injectionKeys.shortcutsKey, shortcuts);
    provide(injectionKeys.languageDirectionKey, languageDirection);

    const databaseSelector = ref<InstanceType<typeof DatabaseSelector> | null>(
      null
    );

    return {
      keys,
      searcher,
      shortcuts,
      languageDirection,
      databaseSelector,
    };
  },
  data() {
    return {
      activeScreen: null,
      dbPath: '',
      companyName: '',
      darkMode: false,
      auditCheckId: 0,
      loginPath: '',
      pendingLogin: null,
      ledgerIntegrityDetails: [],
      signingOutForLan: false,
    } as {
      activeScreen: null | Screen;
      dbPath: string;
      companyName: string;
      darkMode: boolean | undefined;
      auditCheckId: number;
      loginPath: string;
      pendingLogin: null | { countryCode: string; auditCheckId: number };
      ledgerIntegrityDetails: string[];
      signingOutForLan: boolean;
    };
  },
  computed: {
    /** Shown only when the user needs to act soon or is read-only. */
    licenceBanner(): string {
      const status = licence.status;
      if (!status) {
        return '';
      }
      const soon =
        (status.state === 'trial' || status.state === 'active') &&
        status.daysLeft !== undefined &&
        status.daysLeft <= 7;
      return soon || status.state === 'grace' || !status.writable
        ? licenceSummary(status)
        : '';
    },
    licenceReadOnly(): boolean {
      return licence.status ? !licence.status.writable : false;
    },
    language(): string {
      return systemLanguageRef.value;
    },
  },
  watch: {
    language(value: string) {
      this.languageDirection = getLanguageDirection(value);
    },
  },
  async mounted() {
    window.addEventListener(LAN_SESSION_LOST, () => void this.lanSessionLost());
    await this.setInitialScreen();
    const darkMode = !!fyo.singles.SystemSettings?.darkMode;
    setDarkMode(darkMode);
    this.darkMode = darkMode;
  },
  methods: {
    async setInitialScreen(): Promise<void> {
      const lastSelectedFilePath = fyo.config.get('lastSelectedFilePath', null);

      if (
        typeof lastSelectedFilePath !== 'string' ||
        !lastSelectedFilePath.length
      ) {
        this.activeScreen = Screen.DatabaseSelector;
        return;
      }

      await this.fileSelected(lastSelectedFilePath);
    },
    async setSearcher(): Promise<void> {
      this.searcher = new Search(fyo);
      await this.searcher.initializeKeywords();
    },
    async openLicenceSettings(): Promise<void> {
      await routeTo({ path: '/settings', query: { tab: 'Licence' } });
    },
    async setDesk(filePath: string): Promise<void> {
      await setLanguageMap();
      await refreshLicence();
      this.activeScreen = Screen.Desk;
      await this.setDeskRoute();
      await fyo.telemetry.start(true);
      // Not awaited: a slow connection must not hold up opening the company
      void ipc.checkForUpdates();
      this.dbPath = filePath;
      this.companyName = (await fyo.getValue(
        ModelNameEnum.AccountingSettings,
        'companyName'
      )) as string;
      await this.setSearcher();
      updateConfigFiles(fyo);
      if (fyo.isElectron) {
        await remindAboutOffsite(filePath).catch(() => undefined);
      }
    },
    async checkAuditLog(
      filePath: string,
      auditCheckId: number
    ): Promise<boolean> {
      const result = await fyo.db.verifyAuditLog().catch(() => undefined);
      if (
        auditCheckId !== this.auditCheckId ||
        fyo.db.dbPath !== filePath ||
        result?.ok
      ) {
        return false;
      }

      const message = !result
        ? this.t`Unable to verify the company audit log.`
        : this.t`Audit log integrity check failed at entry ${
            result.brokenSeq ?? this.t`unknown`
          }.`;
      showToast({ type: 'warning', message });
      return result?.ok === false;
    },
    newDatabase() {
      this.auditCheckId += 1;
      this.activeScreen = Screen.SetupWizard;
    },
    async fileSelected(filePath: string): Promise<void> {
      const auditCheckId = ++this.auditCheckId;
      fyo.config.set('lastSelectedFilePath', filePath);
      if (filePath !== ':memory:' && !(await ipc.checkDbAccess(filePath))) {
        await showDialog({
          title: this.t`Cannot open file`,
          type: 'error',
          detail: this
            .t`${PRODUCT_NAME} does not have access to the selected file: ${filePath}`,
        });

        fyo.config.set('lastSelectedFilePath', null);
        return;
      }

      try {
        await this.showSetupWizardOrDesk(filePath, auditCheckId);
      } catch (error) {
        await handleErrorWithDialog(error, undefined, true, true);
        await this.showDbSelector();
      }
    },
    async setupComplete(setupWizardOptions: SetupWizardOptions): Promise<void> {
      const auditCheckId = ++this.auditCheckId;
      const companyName = setupWizardOptions.companyName;
      const filePath = await ipc.getDbDefaultPath(companyName);
      await setupInstance(filePath, setupWizardOptions, fyo);
      await this.addFirstAdmin(setupWizardOptions);
      fyo.config.set('lastSelectedFilePath', filePath);
      void this.checkAuditLog(filePath, auditCheckId);
      await this.setDesk(filePath);
    },
    async addFirstAdmin(options: SetupWizardOptions): Promise<void> {
      const username = options.adminUsername?.trim();
      if (!username || !options.adminPassword) {
        return;
      }

      // Signs the new Admin in, so the company stays open.
      await fyo.db.addUser({
        username,
        displayName: options.fullname,
        password: options.adminPassword,
        role: 'Admin',
      });
      setSession(await fyo.db.authStatus());
    },
    async showSetupWizardOrDesk(
      filePath: string,
      auditCheckId: number
    ): Promise<void> {
      clearSession();
      const { countryCode, error, actionSymbol } = await connectToDatabase(
        this.fyo,
        filePath
      );

      if (!countryCode && error && actionSymbol) {
        return await this.handleConnectionFailed(error, actionSymbol);
      }

      // Nothing else may read the company before this check.
      const status = await fyo.db.authStatus();
      setSession(status);
      if (status.hasUsers && !status.user) {
        this.pendingLogin = { countryCode, auditCheckId };
        this.loginPath = filePath;
        this.activeScreen = Screen.Login;
        return;
      }

      await this.openCompany(filePath, countryCode, auditCheckId);
    },
    async loginComplete(): Promise<void> {
      const pending = this.pendingLogin;
      if (!pending) {
        return;
      }

      this.pendingLogin = null;
      const { countryCode, auditCheckId } = pending;
      try {
        await this.openCompany(this.loginPath, countryCode, auditCheckId);
      } catch (error) {
        await handleErrorWithDialog(error, undefined, true, true);
        await this.showDbSelector();
      }
    },
    async lanSessionLost(): Promise<void> {
      if (this.activeScreen !== Screen.Desk || this.signingOutForLan) {
        return;
      }
      this.signingOutForLan = true;
      try {
        showToast({
          type: 'warning',
          message: this
            .t`The host computer restarted. Sign in again to carry on.`,
          duration: 'long',
        });
        await this.signOut();
      } finally {
        this.signingOutForLan = false;
      }
    },
    async signOut(): Promise<void> {
      const filePath = this.dbPath;
      await fyo.db.logout();
      clearSession();
      await fyo.purgeCache();
      this.searcher = null;
      this.activeScreen = null;
      await this.fileSelected(filePath);
    },
    async openCompany(
      filePath: string,
      countryCode: string,
      auditCheckId: number
    ): Promise<void> {
      const auditDamaged = this.checkAuditLog(filePath, auditCheckId);
      const setupComplete = await fyo.getValue(
        ModelNameEnum.AccountingSettings,
        'setupComplete'
      );

      if (!setupComplete) {
        this.activeScreen = Screen.SetupWizard;
        return;
      }

      if (
        !(await initializeInstance(
          filePath,
          false,
          countryCode,
          fyo,
          auditDamaged
        ))
      ) {
        return this.setDesk(filePath);
      }
      // Only an Admin may write print templates (backend/database/users.ts).
      if (can('edit', ModelNameEnum.PrintTemplate)) {
        await updatePrintTemplates(fyo);
      }

      await this.setDesk(filePath);
      void makeRecurringVouchers(fyo);
      void this.warnAboutLedgerIntegrity(filePath);
    },
    async warnAboutLedgerIntegrity(filePath: string): Promise<void> {
      try {
        const issues = await fyo.db.getLedgerIntegrityIssues();
        if (this.dbPath !== filePath) {
          return;
        }
        this.ledgerIntegrityDetails = issues.map((issue) => {
          const referenceType = issue.referenceType ?? this.t`Unknown type`;
          const referenceName = issue.referenceName ?? this.t`Unknown name`;
          if (issue.kind === 'unbalanced') {
            return this
              .t`${referenceType} ${referenceName} has unequal ledger debits and credits.`;
          }

          if (issue.kind === 'missing-reference') {
            return this
              .t`Ledger entry ${issue.entryName} refers to missing ${referenceType} ${referenceName}.`;
          }

          if (issue.kind === 'missing-entries') {
            return this
              .t`${referenceType} ${referenceName} is submitted but has no ledger entries.`;
          }

          return this
            .t`Ledger entry ${issue.entryName} has an incomplete reversal for cancelled ${referenceType} ${referenceName}.`;
        });
      } catch (error) {
        // eslint-disable-next-line no-console
        console.warn('Ledger integrity check failed', error);
        if (this.dbPath === filePath) {
          showToast({
            type: 'warning',
            message: this
              .t`Could not check the ledger integrity of this company.`,
          });
        }
      }
    },
    async handleConnectionFailed(error: Error, actionSymbol: symbol) {
      await this.showDbSelector();

      if (actionSymbol === dbErrorActionSymbols.CancelSelection) {
        return;
      }

      if (actionSymbol === dbErrorActionSymbols.SelectFile) {
        await this.databaseSelector?.existingDatabase();
        return;
      }

      throw error;
    },
    async setDeskRoute(): Promise<void> {
      const { onboardingComplete } = await fyo.doc.getDoc('GetStarted');
      const { hideGetStarted } = await fyo.doc.getDoc('SystemSettings');

      let route = '/get-started';
      if (hideGetStarted || onboardingComplete) {
        route = localStorage.getItem('lastRoute') || '/';
      }

      await routeTo(route);
    },
    async showDbSelector(): Promise<void> {
      this.auditCheckId += 1;
      localStorage.clear();
      fyo.config.set('lastSelectedFilePath', null);
      clearSession();
      this.pendingLogin = null;
      fyo.telemetry.stop();
      await fyo.purgeCache();
      this.activeScreen = Screen.DatabaseSelector;
      this.dbPath = '';
      this.ledgerIntegrityDetails = [];
      this.searcher = null;
      this.companyName = '';
    },
  },
});

function getLanguageDirection(language: string): 'rtl' | 'ltr' {
  return RTL_LANGUAGES.includes(language) ? 'rtl' : 'ltr';
}
</script>
