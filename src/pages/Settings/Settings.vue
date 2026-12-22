<template>
  <FormContainer>
    <template #header>
      <Button v-if="canSave" type="primary" @click="sync">
        {{ t`Save` }}
      </Button>
    </template>
    <template #body>
      <FormHeader
        :form-title="tabLabels[activeTab] ?? ''"
        :form-sub-title="t`Settings`"
        class="sticky top-0 bg-white dark:bg-gray-875 border-b border-line"
      >
      </FormHeader>

      <UsersPanel v-if="activeTab === USERS_TAB" />
      <LicencePanel v-else-if="activeTab === LICENCE_TAB" />
      <EmailPanel v-else-if="activeTab === EMAIL_TAB" />
      <EInvoicePanel v-else-if="activeTab === EINVOICE_TAB" />
      <LanPanel v-else-if="activeTab === NETWORK_TAB" />

      <!-- Section Container -->
      <div
        v-else-if="doc"
        class="overflow-auto custom-scroll custom-scroll-thumb1"
      >
        <section v-if="isSystemTab" class="p-4 border-b border-line">
          <div class="text-muted text-sm mb-1">{{ t`Language` }}</div>
          <LanguageSelector class="w-60" />
        </section>
        <CommonFormSection
          v-for="([name, fields], idx) in activeGroup.entries()"
          :key="name + idx"
          ref="section"
          class="p-4"
          :class="
            idx !== 0 && activeGroup.size > 1 ? 'border-t border-line' : ''
          "
          :show-title="activeGroup.size > 1 && name !== t`Default`"
          :title="name"
          :fields="fields"
          :doc="doc"
          :errors="errors"
          @value-change="onValueChange"
        />
        <section v-if="showBackups" class="p-4 border-t border-line">
          <h3 class="font-semibold mb-3">
            {{ t`Backup Outside This Computer` }}
          </h3>
          <OffsiteBackup class="mb-6" />
          <h3 class="font-semibold mb-3">
            {{ t`Backups on This Computer` }}
          </h3>
          <div class="flex gap-2 mb-4">
            <Button
              type="primary"
              :disabled="backupBusy"
              @click="createBackup"
              >{{ t`Back Up Now` }}</Button
            >
            <Button :disabled="backupBusy" @click="openBackupFolder">{{
              t`Open Backup Folder`
            }}</Button>
          </div>
          <p v-if="backupError" class="text-red-600 mb-3">{{ backupError }}</p>
          <p v-if="!backups.length" class="text-gray-600">
            {{ t`No backups found.` }}
          </p>
          <div
            v-for="backup in backups"
            :key="backup.name"
            class="flex items-center justify-between py-2 border-t border-line"
          >
            <div>
              <div>{{ backup.name }}</div>
              <small class="text-gray-600"
                >{{ fyo.format(new Date(backup.date), 'Datetime') }} ·
                {{ formatBackupSize(backup.size) }}</small
              >
            </div>
            <Button
              :disabled="backupBusy"
              @click="restoreBackup(backup.name)"
              >{{ t`Restore` }}</Button
            >
          </div>
        </section>
      </div>

      <!-- Tab Bar -->
      <div
        v-if="groupedFields && tabs.length > 1"
        class="
          mt-auto
          px-4
          flex flex-wrap
          gap-x-6
          border-t border-line
          flex-shrink-0
          sticky
          bottom-0
          bg-white
          dark:bg-gray-875
        "
      >
        <div
          v-for="key of tabs"
          :key="key"
          class="tab text-base"
          :class="{ 'is-active': key === activeTab }"
          @click="activeTab = key"
        >
          {{ tabLabels[key] }}
        </div>
      </div>
    </template>
  </FormContainer>
</template>
<script lang="ts">
import { DocValue } from 'fyo/core/types';
import { Doc } from 'fyo/model/doc';
import { ValidationError } from 'fyo/utils/errors';
import { ModelNameEnum } from 'models/types';
import { PRODUCT_NAME } from 'utils/brand';
import { Field, Schema } from 'schemas/types';
import Button from 'src/components/Button.vue';
import LanguageSelector from 'src/components/Controls/LanguageSelector.vue';
import OffsiteBackup from 'src/components/OffsiteBackup.vue';
import FormContainer from 'src/components/FormContainer.vue';
import FormHeader from 'src/components/FormHeader.vue';
import { handleErrorWithDialog } from 'src/errorHandling';
import { getErrorMessage } from 'src/utils';
import { evaluateHidden } from 'src/utils/doc';
import { shortcutsKey } from 'src/utils/injectionKeys';
import { offsite } from 'src/utils/offsite';
import { showDialog } from 'src/utils/interactive';
import { docsPathMap } from 'src/utils/misc';
import { docsPathRef } from 'src/utils/refs';
import { UIGroupedFields } from 'src/utils/types';
import { computed, defineComponent, inject } from 'vue';
import { can } from 'src/utils/session';
import CommonFormSection from '../CommonForm/CommonFormSection.vue';
import UsersPanel from './UsersPanel.vue';
import EmailPanel from './EmailPanel.vue';
import EInvoicePanel from './EInvoicePanel.vue';
import LicencePanel from 'src/components/LicencePanel.vue';
import LanPanel from './LanPanel.vue';
import { isLanPath } from 'utils/lanPath';

const COMPONENT_NAME = 'Settings';
const USERS_TAB = 'Users';
const LICENCE_TAB = 'Licence';
const EMAIL_TAB = 'Email';
const EINVOICE_TAB = 'EInvoiceApi';
const NETWORK_TAB = 'Network';

export default defineComponent({
  components: {
    LanguageSelector,
    OffsiteBackup,
    FormContainer,
    Button,
    FormHeader,
    CommonFormSection,
    UsersPanel,
    LicencePanel,
    EmailPanel,
    EInvoicePanel,
    LanPanel,
  },
  provide() {
    return { doc: computed(() => this.doc) };
  },
  setup() {
    return {
      shortcuts: inject(shortcutsKey),
      USERS_TAB,
      LICENCE_TAB,
      EMAIL_TAB,
      EINVOICE_TAB,
      NETWORK_TAB,
    };
  },
  data() {
    return {
      errors: {},
      activeTab: ModelNameEnum.AccountingSettings,
      groupedFields: null,
      backups: [] as { name: string; date: string; size: number }[],
      backupBusy: false,
      backupError: '',
    } as {
      errors: Record<string, string>;
      activeTab: string;
      groupedFields: null | UIGroupedFields;
      backups: { name: string; date: string; size: number }[];
      backupBusy: boolean;
      backupError: string;
    };
  },
  computed: {
    isSystemTab(): boolean {
      return this.activeTab === ModelNameEnum.SystemSettings;
    },
    showBackups(): boolean {
      // Backups of a shared company are made on the computer that has it.
      return (
        this.fyo.isElectron &&
        this.activeTab === ModelNameEnum.SystemSettings &&
        !isLanPath(this.fyo.db.dbPath)
      );
    },
    canSave() {
      return [
        ModelNameEnum.AccountingSettings,
        ModelNameEnum.InventorySettings,
        ModelNameEnum.Defaults,
        ModelNameEnum.POSSettings,
        ModelNameEnum.PayrollSettings,
        ModelNameEnum.PrintSettings,
        ModelNameEnum.SystemSettings,
      ].some((s) => this.fyo.singles[s]?.canSave);
    },
    doc(): Doc | null {
      const doc = this.fyo.singles[this.activeTab];
      if (!doc) {
        return null;
      }

      return doc;
    },
    tabs(): string[] {
      const tabs = [...(this.groupedFields?.keys() ?? [])];
      if (this.fyo.isElectron && can('settings')) {
        tabs.push(EMAIL_TAB);
        if (this.fyo.singles.SystemSettings?.countryCode === 'in') {
          tabs.push(EINVOICE_TAB);
        }
      }
      if (!can('users')) {
        return [...tabs, LICENCE_TAB];
      }
      return this.fyo.isElectron
        ? [...tabs, USERS_TAB, NETWORK_TAB, LICENCE_TAB]
        : [...tabs, USERS_TAB, LICENCE_TAB];
    },
    tabLabels(): Record<string, string> {
      return {
        [USERS_TAB]: this.t`Users`,
        [LICENCE_TAB]: this.t`Licence`,
        [EMAIL_TAB]: this.t`Email`,
        [EINVOICE_TAB]: this.t`E-invoice API`,
        [NETWORK_TAB]: this.t`Network`,
        [ModelNameEnum.AccountingSettings]: this.t`General`,
        [ModelNameEnum.PrintSettings]: this.t`Print`,
        [ModelNameEnum.InventorySettings]: this.t`Inventory`,
        [ModelNameEnum.Defaults]: this.t`Defaults`,
        [ModelNameEnum.POSSettings]: this.t`POS Settings`,
        [ModelNameEnum.PayrollSettings]: this.t`Payroll`,
        [ModelNameEnum.SystemSettings]: this.t`System`,
      };
    },
    schemas(): Schema[] {
      const enableInventory =
        !!this.fyo.singles.AccountingSettings?.enableInventory;
      const enablePOS = !!this.fyo.singles.InventorySettings?.enablePointOfSale;
      const showRetailFeatures =
        !!this.fyo.singles.AccountingSettings?.showRetailFeatures;

      return [
        ModelNameEnum.AccountingSettings,
        ModelNameEnum.InventorySettings,
        ModelNameEnum.Defaults,
        ModelNameEnum.POSSettings,
        ModelNameEnum.PayrollSettings,
        ModelNameEnum.PrintSettings,
        ModelNameEnum.SystemSettings,
      ]
        .filter((s) => {
          if (!this.fyo.schemaMap[s]) {
            // Payroll comes with the Indian schemas.
            return false;
          }

          if (s === ModelNameEnum.InventorySettings && !enableInventory) {
            return false;
          }

          if (
            s === ModelNameEnum.POSSettings &&
            (!showRetailFeatures || !enablePOS)
          ) {
            return false;
          }

          return true;
        })
        .map((s) => this.fyo.schemaMap[s]!);
    },
    activeGroup(): Map<string, Field[]> {
      if (!this.groupedFields) {
        return new Map();
      }

      const group = this.groupedFields.get(this.activeTab);
      if (!group) {
        throw new ValidationError(
          `Tab group ${this.activeTab} has no value set`
        );
      }

      return group;
    },
  },
  watch: {
    '$route.query.tab'() {
      this.openRouteTab();
    },
    showBackups(visible: boolean) {
      if (visible) {
        void this.loadBackups();
      }
    },
  },
  mounted() {
    if (this.fyo.store.isDevelopment) {
      // @ts-ignore
      window.settings = this;
    }

    this.update();
  },
  activated(): void {
    this.openRouteTab();
    docsPathRef.value = docsPathMap.Settings ?? '';
    if (this.showBackups) {
      void this.loadBackups();
    }
    this.shortcuts?.pmod.set(COMPONENT_NAME, ['KeyS'], async () => {
      if (!this.canSave) {
        return;
      }

      await this.sync();
    });
  },
  async deactivated(): Promise<void> {
    docsPathRef.value = '';
    this.shortcuts?.delete(COMPONENT_NAME);
    if (!this.canSave) {
      return;
    }
    await this.reset();
  },
  methods: {
    openRouteTab() {
      const tab = this.$route.query.tab;
      if (
        this.$route.path === '/settings' &&
        typeof tab === 'string' &&
        (tab === LICENCE_TAB ||
          tab === EMAIL_TAB ||
          this.schemas.some(({ name }) => name === tab))
      ) {
        this.activeTab = tab;
      }
    },
    async reset() {
      const resetableDocs = this.schemas
        .map(({ name }) => this.fyo.singles[name])
        .filter((doc) => doc?.dirty) as Doc[];

      for (const doc of resetableDocs) {
        await doc.load();
      }

      this.update();
    },
    async sync(): Promise<void> {
      const syncableDocs = this.schemas
        .map(({ name }) => this.fyo.singles[name])
        .filter((doc) => doc?.canSave) as Doc[];

      for (const doc of syncableDocs) {
        await this.syncDoc(doc);
      }

      this.update();
      await showDialog({
        title: this.t`Reload ${PRODUCT_NAME}?`,
        detail: this.t`Changes made to settings will be visible on reload.`,
        type: 'info',
        buttons: [
          {
            label: this.t`Yes`,
            isPrimary: true,
            action: ipc.reloadWindow.bind(ipc),
          },
          {
            label: this.t`No`,
            action: () => null,
            isEscape: true,
          },
        ],
      });
    },
    async syncDoc(doc: Doc): Promise<void> {
      try {
        await doc.sync();
        this.updateGroupedFields();
      } catch (error) {
        await handleErrorWithDialog(error, doc);
      }
    },
    async onValueChange(field: Field, value: DocValue): Promise<void> {
      const { fieldname } = field;
      delete this.errors[fieldname];

      try {
        await this.doc?.set(fieldname, value ?? '');
      } catch (err) {
        if (!(err instanceof Error)) {
          return;
        }

        this.errors[fieldname] = getErrorMessage(err, this.doc ?? undefined);
      }

      this.update();
    },
    update(): void {
      this.updateGroupedFields();
    },
    async loadBackups(): Promise<void> {
      try {
        this.backups = await ipc.listBackups();
        this.backupError = '';
      } catch (error) {
        this.backupError =
          error instanceof Error ? getErrorMessage(error) : String(error);
      }
    },
    formatBackupSize(size: number): string {
      if (size < 1024) return `${size} B`;
      if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
      return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    },
    async createBackup(): Promise<void> {
      this.backupBusy = true;
      try {
        await ipc.backUpNow();
        await offsite('run');
        await this.loadBackups();
      } catch (error) {
        this.backupError =
          error instanceof Error ? getErrorMessage(error) : String(error);
      } finally {
        this.backupBusy = false;
      }
    },
    async openBackupFolder(): Promise<void> {
      try {
        await ipc.openBackupFolder();
      } catch (error) {
        this.backupError =
          error instanceof Error ? getErrorMessage(error) : String(error);
      }
    },
    async restoreBackup(name: string): Promise<void> {
      const confirmed = await showDialog({
        title: this.t`Restore backup?`,
        detail: this.t`This will replace the current data with this backup.`,
        type: 'warning',
        buttons: [
          { label: this.t`Restore`, isPrimary: true, action: () => true },
          { label: this.t`Cancel`, action: () => false, isEscape: true },
        ],
      });
      if (!confirmed) return;
      this.backupBusy = true;
      this.backupError = '';
      try {
        await ipc.restoreBackup(name);
      } catch (error) {
        this.backupError =
          error instanceof Error ? getErrorMessage(error) : String(error);
      } finally {
        this.backupBusy = false;
      }
    },
    updateGroupedFields(): void {
      const grouped: UIGroupedFields = new Map();
      const fields: Field[] = this.schemas.map((s) => s.fields).flat();

      for (const field of fields) {
        const schemaName = field.schemaName!;
        if (!grouped.has(schemaName)) {
          grouped.set(schemaName, new Map());
        }

        const tabbed = grouped.get(schemaName)!;
        const section = field.section ?? this.t`Miscellaneous`;
        if (!tabbed.has(section)) {
          tabbed.set(section, []);
        }

        if (field.meta) {
          continue;
        }

        const doc = this.fyo.singles[schemaName];
        if (evaluateHidden(field, doc)) {
          continue;
        }

        tabbed.get(section)!.push(field);
      }

      this.groupedFields = grouped;
    },
  },
});
</script>
