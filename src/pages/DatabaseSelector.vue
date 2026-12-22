<template>
  <div
    class="flex-1 flex justify-center items-center bg-gray-25 dark:bg-gray-900"
    :class="{
      'pointer-events-none': loadingDatabase,
      'window-drag': platform !== 'Windows',
    }"
  >
    <div
      class="
        w-full w-form
        shadow-lg
        rounded-lg
        border
        dark:border-gray-800
        relative
        bg-white
        dark:bg-gray-875
        window-no-drag
      "
      style="height: 700px"
    >
      <!-- Welcome -->
      <div class="px-4 py-4">
        <h1 class="text-2xl font-semibold select-none dark:text-gray-25">
          {{ t`Welcome to ${PRODUCT_NAME}` }}
        </h1>
        <p class="text-gray-600 dark:text-gray-400 text-base select-none">
          {{
            t`Create a new company or select an existing one from your computer`
          }}
        </p>
      </div>

      <hr class="dark:border-gray-800" />

      <!-- New File (Blue Icon) -->
      <div
        data-testid="create-new-file"
        class="px-4 h-row-largest flex flex-row items-center gap-4 p-2"
        :class="
          creatingDemo
            ? ''
            : 'hover:bg-gray-50 dark:hover:bg-gray-890 cursor-pointer'
        "
        @click="newDatabase"
      >
        <div class="w-8 h-8 rounded-full bg-blue-500 relative flex-center">
          <feather-icon
            name="plus"
            class="text-white dark:text-gray-900 w-5 h-5"
          />
        </div>

        <div>
          <p class="font-medium dark:text-gray-200">
            {{ t`New Company` }}
          </p>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{ t`Create a new company and store it on your computer` }}
          </p>
        </div>
      </div>

      <!-- Existing File (Green Icon) -->
      <div
        class="px-4 h-row-largest flex flex-row items-center gap-4 p-2"
        :class="
          creatingDemo
            ? ''
            : 'hover:bg-gray-50 dark:hover:bg-gray-890 cursor-pointer'
        "
        @click="existingDatabase"
      >
        <div
          class="
            w-8
            h-8
            rounded-full
            bg-green-500
            dark:bg-green-600
            relative
            flex-center
          "
        >
          <feather-icon
            name="upload"
            class="w-4 h-4 text-white dark:text-gray-900"
          />
        </div>
        <div>
          <p class="font-medium dark:text-gray-200">
            {{ t`Existing Company` }}
          </p>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{ t`Load an existing company from your computer` }}
          </p>
        </div>
      </div>

      <!-- Shared over the LAN -->
      <div
        data-testid="shared-company"
        class="px-4 h-row-largest flex flex-row items-center gap-4 p-2"
        :class="
          creatingDemo
            ? ''
            : 'hover:bg-gray-50 dark:hover:bg-gray-890 cursor-pointer'
        "
        @click="openShared = !creatingDemo"
      >
        <div
          class="
            w-8
            h-8
            rounded-full
            bg-gray-600
            dark:bg-gray-500
            relative
            flex-center
          "
        >
          <feather-icon name="wifi" class="w-4 h-4 text-white" />
        </div>
        <div>
          <p class="font-medium dark:text-gray-200">
            {{ t`Shared Company` }}
          </p>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{ t`Open a company shared from another computer in your office` }}
          </p>
        </div>
      </div>

      <!-- Restore from Backup -->
      <div
        data-testid="restore-company"
        class="px-4 h-row-largest flex flex-row items-center gap-4 p-2"
        :class="
          creatingDemo
            ? ''
            : 'hover:bg-gray-50 dark:hover:bg-gray-890 cursor-pointer'
        "
        @click="openRestore = !creatingDemo"
      >
        <div
          class="
            w-8
            h-8
            rounded-full
            bg-yellow-600
            dark:bg-yellow-700
            relative
            flex-center
          "
        >
          <feather-icon name="rotate-ccw" class="w-4 h-4 text-white" />
        </div>
        <div>
          <p class="font-medium dark:text-gray-200">
            {{ t`Restore from Backup` }}
          </p>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{ t`Bring back a company from Google Drive, a folder or a file` }}
          </p>
        </div>
      </div>

      <!-- Create Demo (Pink Icon) -->
      <div
        v-if="!files?.length"
        class="px-4 h-row-largest flex flex-row items-center gap-4 p-2"
        :class="
          creatingDemo
            ? ''
            : 'hover:bg-gray-50 dark:hover:bg-gray-890 cursor-pointer'
        "
        @click="createDemo"
      >
        <div
          class="
            w-8
            h-8
            rounded-full
            bg-pink-500
            dark:bg-pink-600
            relative
            flex-center
          "
        >
          <feather-icon name="monitor" class="w-4 h-4 text-white" />
        </div>
        <div>
          <p class="font-medium dark:text-gray-200">
            {{ t`Create Demo` }}
          </p>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {{ t`Create a demo company to try out ${PRODUCT_NAME}` }}
          </p>
        </div>
      </div>
      <hr class="dark:border-gray-800" />

      <!-- File List -->
      <div class="overflow-y-auto" style="max-height: 276px">
        <div
          v-for="(file, i) in files"
          :key="file.dbPath"
          class="h-row-largest px-4 flex gap-4 items-center"
          :class="
            creatingDemo
              ? ''
              : 'hover:bg-gray-50 dark:hover:bg-gray-890 cursor-pointer'
          "
          :title="
            isShared(file.dbPath)
              ? t`${file.companyName} shared from another computer`
              : t`${file.companyName} stored at ${file.dbPath}`
          "
          @click="selectFile(file)"
        >
          <div
            class="
              w-8
              h-8
              rounded-full
              flex
              justify-center
              items-center
              bg-gray-200
              dark:bg-gray-800
              text-gray-500
              font-semibold
              flex-shrink-0
              text-base
            "
          >
            {{ i + 1 }}
          </div>
          <div class="w-full">
            <div class="flex justify-between overflow-x-auto items-baseline">
              <h2 class="font-medium dark:text-gray-200">
                {{ file.companyName }}
              </h2>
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
            class="
              ms-auto
              p-2
              hover:bg-red-200
              dark:hover:bg-red-900 dark:hover:bg-opacity-40
              rounded-full
              w-8
              h-8
              text-gray-600
              dark:text-gray-400
              hover:text-red-400
              dark:hover:text-red-200
            "
            @click.stop="() => deleteDb(i)"
          >
            <feather-icon name="x" class="w-4 h-4" />
          </button>
        </div>
      </div>
      <hr v-if="files?.length" class="dark:border-gray-800" />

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
        <button
          v-if="files?.length"
          class="
            text-sm
            bg-gray-100
            dark:bg-gray-890
            hover:bg-gray-200
            dark:hover:bg-gray-900
            rounded
            px-4
            py-1.5
            w-auto
            h-8
            no-scrollbar
            overflow-x-auto
            whitespace-nowrap
          "
          :disabled="creatingDemo"
          @click="createDemo"
        >
          {{ creatingDemo ? t`Please Wait` : t`Create Demo` }}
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
                border
                dark:border-gray-800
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
                border
                dark:border-gray-800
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
              border
              dark:border-gray-800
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
