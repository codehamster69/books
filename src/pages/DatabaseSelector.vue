<template>
  <div
    class="flex-1 flex justify-center items-center dark:bg-gray-890"
    :class="{
      'pointer-events-none': loadingDatabase,
      'window-drag': platform !== 'Windows',
    }"
  >
    <div
      class="
        w-full w-form
        rounded-2xl
        border border-line
        relative
        bg-white
        dark:bg-gray-875
        window-no-drag
      "
      style="height: 700px"
    >
      <!-- Welcome -->
      <div class="px-6 pt-6 pb-4 flex items-center gap-4 select-none">
        <svg
          viewBox="0 0 120 94"
          class="w-16 flex-shrink-0"
          fill="none"
          stroke="var(--accent)"
          stroke-width="5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            class="draw"
            pathLength="1"
            d="M57 20 C44 10 26 8 10 10 V74 C26 72 44 74 57 84 Z"
          />
          <path
            class="draw"
            pathLength="1"
            d="M63 20 C76 10 94 8 110 10 V74 C94 72 76 74 63 84 Z"
          />
          <path
            class="draw"
            pathLength="1"
            style="animation-delay: 450ms"
            stroke="var(--mark)"
            stroke-width="8"
            d="M22 44 L31 53 L46 34"
          />
        </svg>
        <div>
          <h1 class="text-3xl font-semibold leading-tight dark:text-gray-25">
            {{ t`Welcome to ${PRODUCT_NAME}` }}
          </h1>
          <p class="text-muted text-base mt-1">
            {{ t`Choose a company to open, or start a new one.` }}
          </p>
        </div>
      </div>

      <div class="px-6 pb-5 grid grid-cols-2 gap-3 rise">
        <button
          data-testid="create-new-file"
          class="choice"
          :disabled="creatingDemo"
          @click="newDatabase"
        >
          <feather-icon name="plus" class="w-6 h-6 text-accent flex-shrink-0" />
          <span>
            <span class="block text-lg font-semibold dark:text-gray-25">
              {{ t`New Company` }}
            </span>
            <span class="block text-sm text-muted">
              {{ t`Start fresh books on this computer` }}
            </span>
          </span>
        </button>
        <button
          class="choice"
          :disabled="creatingDemo"
          @click="existingDatabase"
        >
          <feather-icon
            name="folder"
            class="w-6 h-6 text-accent flex-shrink-0"
          />
          <span>
            <span class="block text-lg font-semibold dark:text-gray-25">
              {{ t`Existing Company` }}
            </span>
            <span class="block text-sm text-muted">
              {{ t`Open a company file you already have` }}
            </span>
          </span>
        </button>
        <button
          data-testid="shared-company"
          class="choice"
          :disabled="creatingDemo"
          @click="openShared = true"
        >
          <feather-icon name="wifi" class="w-6 h-6 text-accent flex-shrink-0" />
          <span>
            <span class="block text-lg font-semibold dark:text-gray-25">
              {{ t`Shared Company` }}
            </span>
            <span class="block text-sm text-muted">
              {{ t`Open one from another computer in your office` }}
            </span>
          </span>
        </button>
        <button
          data-testid="restore-company"
          class="choice"
          :disabled="creatingDemo"
          @click="openRestore = true"
        >
          <feather-icon
            name="rotate-ccw"
            class="w-6 h-6 text-accent flex-shrink-0"
          />
          <span>
            <span class="block text-lg font-semibold dark:text-gray-25">
              {{ t`Restore from Backup` }}
            </span>
            <span class="block text-sm text-muted">
              {{
                t`Bring back a company from Google Drive, a folder or a file`
              }}
            </span>
          </span>
        </button>
        <button
          v-if="!files?.length"
          class="choice col-span-2"
          :disabled="creatingDemo"
          @click="createDemo"
        >
          <feather-icon name="play" class="w-6 h-6 text-accent flex-shrink-0" />
          <span>
            <span class="block text-lg font-semibold dark:text-gray-25">
              {{ creatingDemo ? t`Please Wait` : t`Create Demo` }}
            </span>
            <span class="block text-sm text-muted">
              {{ t`Try ${PRODUCT_NAME} with made-up numbers` }}
            </span>
          </span>
        </button>
      </div>

      <h2
        v-if="files?.length"
        class="px-6 pb-2 text-sm font-semibold text-muted select-none"
      >
        {{ t`Your companies` }}
      </h2>
      <hr class="border-line" />

      <!-- File List -->
      <div class="overflow-y-auto" style="max-height: 290px">
        <div
          v-for="(file, i) in files"
          :key="file.dbPath"
          class="h-row-largest px-6 flex gap-4 items-center"
          :class="creatingDemo ? '' : 'row-line cursor-pointer'"
          :title="
            isShared(file.dbPath)
              ? t`${file.companyName} shared from another computer`
              : t`${file.companyName} stored at ${file.dbPath}`
          "
          @click="selectFile(file)"
        >
          <div class="w-full">
            <div class="flex justify-between overflow-x-auto items-baseline">
              <h3 class="text-lg font-medium dark:text-gray-25">
                {{ file.companyName }}
              </h3>
              <p
                class="
                  whitespace-nowrap
                  text-sm text-gray-600
                  dark:text-gray-400
                "
              >
                {{ formatDate(file.modified) }}
              </p>
            </div>
            <p
              class="
                text-sm text-gray-600
                dark:text-gray-400
                overflow-x-auto
                no-scrollbar
                whitespace-nowrap
              "
            >
              {{
                isShared(file.dbPath)
                  ? t`Shared from another computer`
                  : truncate(file.dbPath)
              }}
            </p>
          </div>
          <button
            class="btn ms-auto p-2 text-red-600 dark:text-red-400"
            :title="t`Delete ${file.companyName}`"
            :aria-label="t`Delete ${file.companyName}`"
            @click.stop="() => deleteDb(i)"
          >
            <feather-icon name="trash-2" class="w-4 h-4" />
          </button>
        </div>
      </div>
      <hr v-if="files?.length" class="border-line" />

      <!-- Language Selector -->
      <div
        class="
          w-full
          flex
          justify-between
          items-center
          absolute
          p-4
          text-gray-900
          dark:text-gray-100
        "
        style="top: 100%; transform: translateY(-100%)"
      >
        <LanguageSelector v-show="!creatingDemo" class="text-sm w-28" />
        <button
          class="link text-sm text-muted mx-2 flex-shrink-0"
          data-testid="about"
          @click="about.open = true"
        >
          {{ t`Version ${appVersion}` }}
        </button>
        <button
          v-if="licenceText"
          class="
            text-sm text-gray-600
            dark:text-gray-400
            hover:underline
            truncate
            mx-2
          "
          :class="licenceWritable ? '' : 'text-red-600 dark:text-red-400'"
          data-testid="licence-status"
          @click="openLicence = true"
        >
          {{ licenceText }}
        </button>
      </div>
    </div>
    <Loading
      v-if="creatingDemo"
      :open="creatingDemo"
      :show-x="false"
      :full-width="true"
      :percent="creationPercent"
      :message="creationMessage"
    />

    <Modal :open-modal="openShared" @closemodal="openShared = false">
      <form
        class="p-4 flex flex-col gap-3 w-form text-base dark:text-gray-200"
        data-testid="shared-company-form"
        @submit.prevent="connectShared"
      >
        <h2 class="text-lg font-semibold">{{ t`Shared Company` }}</h2>
        <p class="text-sm text-gray-600 dark:text-gray-400">
          {{
            t`On the computer that has the company, open Settings, Network, and turn on sharing. Then enter what it shows.`
          }}
        </p>
        <div class="flex gap-2">
          <label class="flex flex-col gap-1 text-sm flex-1">
            <span class="text-gray-600 dark:text-gray-400">{{
              t`Address`
            }}</span>
            <input
              v-model="shared.host"
              class="
                p-2
                rounded
                border border-line
                bg-transparent
                outline-none
                focus:border-gray-400
              "
              placeholder="192.168.1.20"
              spellcheck="false"
            />
          </label>
          <label class="flex flex-col gap-1 text-sm w-28">
            <span class="text-gray-600 dark:text-gray-400">{{ t`Port` }}</span>
            <input
              v-model.number="shared.port"
              type="number"
              class="
                p-2
                rounded
                border border-line
                bg-transparent
                outline-none
                focus:border-gray-400
              "
            />
          </label>
        </div>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-gray-600 dark:text-gray-400">{{
            t`Sharing code`
          }}</span>
          <input
            v-model="shared.code"
            class="
              p-2
              rounded
              border border-line
              bg-transparent
              outline-none
              focus:border-gray-400
              font-mono
            "
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
            spellcheck="false"
          />
        </label>
        <p v-if="shared.error" class="text-sm text-red-600 dark:text-red-400">
          {{ shared.error }}
        </p>
        <div class="flex justify-between">
          <Button @click="openShared = false">{{ t`Cancel` }}</Button>
          <Button
            type="primary"
            :disabled="
              shared.busy || !shared.host.trim() || !shared.code.trim()
            "
            >{{ shared.busy ? t`Connecting` : t`Connect` }}</Button
          >
        </div>
      </form>
    </Modal>
    <Modal :open-modal="openRestore" @closemodal="openRestore = false">
      <RestoreBackup @close="openRestore = false" @restored="openRestored" />
    </Modal>
    <Modal :open-modal="openLicence" @closemodal="openLicence = false">
      <div class="w-form">
        <h2 class="text-xl font-semibold px-4 pt-4 dark:text-gray-100">
          {{ t`Licence` }}
        </h2>
        <LicencePanel />
      </div>
    </Modal>

    <!-- Base Count Selection when Dev -->
    <Modal :open-modal="openModal" @closemodal="openModal = false">
      <div class="p-4 text-gray-900 dark:text-gray-100 w-form">
        <h2 class="text-xl font-semibold select-none">Set Base Count</h2>
        <p class="text-base mt-2">
          Base Count is a lower bound on the number of entries made when
          creating the dummy instance.
        </p>
        <div class="flex my-12 justify-center items-baseline gap-4 text-base">
          <label for="basecount" class="text-gray-600 dark:text-gray-400"
            >Base Count</label
          >
          <input
            v-model="baseCount"
            type="number"
            name="basecount"
            class="
              bg-gray-100
              dark:bg-gray-875
              focus:bg-gray-200
              dark:focus:bg-gray-890
              rounded-md
              px-2
              py-1
              outline-none
            "
          />
        </div>
        <div class="flex justify-between">
          <Button @click="openModal = false">Cancel</Button>
          <Button
            type="primary"
            @click="
              () => {
                openModal = false;
                startDummyInstanceSetup();
              }
            "
            >Create</Button
          >
        </div>
      </div>
    </Modal>
  </div>
</template>
<script lang="ts">
import { setupDummyInstance } from 'dummy';
import { t } from 'fyo';
import { PRODUCT_NAME } from 'utils/brand';
import { Verb } from 'fyo/telemetry/types';
import { DateTime } from 'luxon';
import Button from 'src/components/Button.vue';
import LanguageSelector from 'src/components/Controls/LanguageSelector.vue';
import FeatherIcon from 'src/components/FeatherIcon.vue';
import Loading from 'src/components/Loading.vue';
import Modal from 'src/components/Modal.vue';
import RestoreBackup from 'src/components/RestoreBackup.vue';
import LicencePanel from 'src/components/LicencePanel.vue';
import { licence, licenceSummary, refreshLicence } from 'src/utils/licence';
import { fyo } from 'src/initFyo';
import { showDialog } from 'src/utils/interactive';
import { updateConfigFiles } from 'src/utils/misc';
import { about } from 'src/utils/refs';
import { deleteDb, getSavePath, getSelectedFilePath } from 'src/utils/ui';
import type { ConfigFilesWithModified } from 'utils/types';
import { isLanPath } from 'utils/lanPath';
import { unwrap } from 'src/utils/lan';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'DatabaseSelector',
  components: {
    LanguageSelector,
    Loading,
    FeatherIcon,
    Modal,
    Button,
    LicencePanel,
    RestoreBackup,
  },
  emits: ['file-selected', 'new-database'],
  setup() {
    return { about };
  },
  data() {
    return {
      PRODUCT_NAME,
      openModal: false,
      openLicence: false,
      openShared: false,
      openRestore: false,
      shared: { host: '', port: 47820, code: '', busy: false, error: '' },
      licence,
      baseCount: 100,
      creationMessage: '',
      creationPercent: 0,
      creatingDemo: false,
      loadingDatabase: false,
      files: [],
    } as {
      openModal: boolean;
      openLicence: boolean;
      openShared: boolean;
      openRestore: boolean;
      shared: {
        host: string;
        port: number;
        code: string;
        busy: boolean;
        error: string;
      };
      licence: typeof licence;
      baseCount: number;
      creationMessage: string;
      creationPercent: number;
      creatingDemo: boolean;
      loadingDatabase: boolean;
      files: ConfigFilesWithModified[];
    };
  },
  computed: {
    appVersion(): string {
      return fyo.store.appVersion;
    },
    licenceText(): string {
      const status = this.licence.status;
      return status && status.state !== 'unenforced'
        ? licenceSummary(status)
        : '';
    },
    licenceWritable(): boolean {
      return this.licence.status?.writable ?? true;
    },
  },
  async mounted() {
    await this.setFiles();
    await refreshLicence();

    if (fyo.store.isDevelopment) {
      // @ts-ignore
      window.ds = this;
    }
  },
  methods: {
    isShared(dbPath: string) {
      return isLanPath(dbPath);
    },
    openRestored(filePath: string) {
      this.openRestore = false;
      this.emitFileSelected(filePath);
    },
    async connectShared() {
      this.shared.busy = true;
      this.shared.error = '';
      try {
        const { dbPath } = await unwrap<{ dbPath: string }>(
          ipc.lan.addConnection(
            this.shared.host,
            this.shared.port,
            this.shared.code
          )
        );
        this.openShared = false;
        this.shared.code = '';
        await this.setFiles();
        this.emitFileSelected(dbPath);
      } catch (error) {
        this.shared.error = (error as Error).message;
      } finally {
        this.shared.busy = false;
      }
    },
    truncate(value: string) {
      if (value.length < 72) {
        return value;
      }

      return '...' + value.slice(value.length - 72);
    },
    formatDate(isoDate: string) {
      return DateTime.fromISO(isoDate).toRelative();
    },
    async deleteDb(i: number) {
      const file = this.files[i];
      const setFiles = this.setFiles.bind(this);

      await showDialog({
        title: isLanPath(file.dbPath)
          ? t`Remove ${file.companyName} from this list?`
          : t`Delete ${file.companyName}?`,
        detail: isLanPath(file.dbPath)
          ? t`The company stays on the computer that shares it.`
          : t`Database file: ${file.dbPath}`,
        type: 'warning',
        buttons: [
          {
            label: this.t`Yes`,
            async action() {
              await deleteDb(file.dbPath);
              await setFiles();
            },
            isPrimary: true,
          },
          {
            label: this.t`No`,
            action() {
              return null;
            },
            isEscape: true,
          },
        ],
      });
    },
    async createDemo() {
      if (!fyo.store.isDevelopment) {
        await this.startDummyInstanceSetup();
      } else {
        this.openModal = true;
      }
    },
    async startDummyInstanceSetup() {
      const { filePath, canceled } = await getSavePath('demo', 'db');
      if (canceled || !filePath) {
        return;
      }

      this.creatingDemo = true;
      await setupDummyInstance(
        filePath,
        fyo,
        1,
        this.baseCount,
        (message, percent) => {
          this.creationMessage = message;
          this.creationPercent = percent;
        }
      );

      updateConfigFiles(fyo);
      await fyo.purgeCache();
      await this.setFiles();
      this.fyo.telemetry.log(Verb.Created, 'dummy-instance');
      this.creatingDemo = false;
      this.$emit('file-selected', filePath);
    },
    async setFiles() {
      const dbList = await ipc.getDbList();
      this.files = dbList?.sort(
        (a, b) => Date.parse(b.modified) - Date.parse(a.modified)
      );
    },
    newDatabase() {
      if (this.creatingDemo) {
        return;
      }
      // Setting up a company writes to it, which needs a trial or licence.
      if (!this.licenceWritable) {
        this.openLicence = true;
        return;
      }

      this.$emit('new-database');
    },
    async existingDatabase() {
      if (this.creatingDemo) {
        return;
      }

      const filePath = (await getSelectedFilePath())?.filePaths?.[0];
      this.emitFileSelected(filePath);
    },
    selectFile(file: ConfigFilesWithModified) {
      if (this.creatingDemo) {
        return;
      }

      this.emitFileSelected(file.dbPath);
    },
    emitFileSelected(filePath: string) {
      if (!filePath) {
        return;
      }

      this.$emit('file-selected', filePath);
    },
  },
});
</script>
<style scoped>
.choice {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.875rem 1rem;
  text-align: start;
  border: 1px solid var(--line);
  border-radius: 14px;
  transition: border-color 150ms ease-out, transform 150ms ease-out,
    box-shadow 150ms ease-out;
}
.choice:hover,
.choice:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
  transform: translateY(-2px);
}
.choice:disabled {
  opacity: 0.5;
  pointer-events: none;
}
</style>
