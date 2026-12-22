<template>
  <Modal :open-modal="about.open" @closemodal="close">
    <div
      class="p-4 flex flex-col gap-3 text-sm text-gray-800 dark:text-gray-200"
      :style="{ width: texts ? '40rem' : '24rem', maxWidth: '100%' }"
    >
      <template v-if="!texts">
        <div>
          <p class="text-lg font-semibold">{{ productName }}</p>
          <p class="text-gray-600 dark:text-gray-500">
            {{ t`Version ${version}` }}
          </p>
        </div>
        <div class="flex items-center gap-3">
          <Button
            type="primary"
            class="flex-shrink-0"
            data-testid="check-updates"
            :disabled="checking"
            @click="checkForUpdates"
          >
            {{ checking ? t`Checking...` : t`Check for updates` }}
          </Button>
          <Button
            v-if="canDownload"
            class="flex-shrink-0"
            @click="openDownloadPage"
          >
            {{ t`Download` }}
          </Button>
        </div>
        <p v-if="updateMessage" role="status" data-testid="update-status">
          {{ updateMessage }}
        </p>
        <p>
          {{
            t`Based on Frappe Books, copyright Frappe Technologies Pvt. Ltd. and contributors. Changes copyright Rohan and Ledra contributors.`
          }}
        </p>
        <p>{{ t`Free software under the GNU AGPL v3, with no warranty.` }}</p>
        <button :class="linkClass" @click="openSource">
          {{ t`Source code for this version` }}
        </button>
        <button :class="linkClass" @click="showLicences">
          {{ t`Licences and notices` }}
        </button>
      </template>
      <template v-else>
        <button :class="linkClass" @click="texts = ''">{{ t`Back` }}</button>
        <pre
          class="
            overflow-auto
            custom-scroll
            whitespace-pre-wrap
            text-xs
            border
            dark:border-gray-800
            rounded
            p-2
          "
          style="max-height: 60vh"
          dir="ltr"
          >{{ texts }}</pre
        >
      </template>
    </div>
  </Modal>
</template>
<script lang="ts">
import { fyo } from 'src/initFyo';
import { about } from 'src/utils/refs';
import { DOWNLOAD_URL, PRODUCT_NAME, REPO_URL } from 'utils/brand';
import type { UpdateCheck } from 'utils/ipc/types';
import { defineComponent } from 'vue';
import Button from './Button.vue';
import Modal from './Modal.vue';

/** Written into the built app by build/scripts/thirdPartyNotices.mjs. */
const LEGAL_FILES = ['NOTICE', 'LICENSE', 'THIRD_PARTY_NOTICES'];

export default defineComponent({
  components: { Button, Modal },
  setup() {
    return { about };
  },
  data() {
    return {
      texts: '',
      checking: false,
      update: null as UpdateCheck | null,
      productName: PRODUCT_NAME,
      linkClass: 'link self-start',
    };
  },
  computed: {
    version(): string {
      return fyo.store.appVersion;
    },
    canDownload(): boolean {
      return ['available', 'failed'].includes(this.update?.status ?? '');
    },
    updateMessage(): string {
      const version = this.update?.version ?? '';
      switch (this.update?.status) {
        case 'latest':
          return this.t`You have the latest version.`;
        case 'available':
          return this
            .t`Version ${version} is available. Download it and drag it into Applications to replace this one. Your companies are kept.`;
        case 'downloading':
          return this
            .t`Version ${version} is being downloaded. You will be asked to restart when it is ready.`;
        case 'offline':
          return this
            .t`Could not check for updates. Connect to the internet and try again.`;
        case 'failed':
          return this
            .t`Could not check for updates. You can get the latest version from the download page.`;
        default:
          return '';
      }
    },
  },
  watch: {
    'about.check'(check: boolean) {
      if (check) {
        this.about.check = false;
        void this.checkForUpdates();
      }
    },
  },
  methods: {
    close() {
      this.texts = '';
      this.update = null;
      this.about.open = false;
    },
    async checkForUpdates() {
      if (this.checking) {
        return;
      }

      this.checking = true;
      this.update = null;
      try {
        this.update = (await ipc.checkForUpdates(true)) ?? null;
      } catch {
        this.update = { status: 'failed' };
      } finally {
        this.checking = false;
      }
    },
    openDownloadPage() {
      ipc.openExternalUrl(DOWNLOAD_URL);
    },
    openSource() {
      ipc.openExternalUrl(`${REPO_URL}/tree/v${this.version}`);
    },
    async showLicences() {
      try {
        const texts = await Promise.all(
          LEGAL_FILES.map(async (name) => {
            const response = await fetch(`/legal/${name}.txt`);
            const type = response.headers.get('content-type') ?? '';
            // The dev server answers unknown paths with the app's HTML.
            if (!response.ok || type.includes('html')) {
              throw new Error(`${name} is not in this build`);
            }
            return await response.text();
          })
        );
        this.texts = texts.join('\n\n');
      } catch {
        this.texts = this.t`The licence texts come with the installed app.`;
      }
    },
  },
});
</script>
