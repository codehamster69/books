<template>
  <Modal :open-modal="open" @closemodal="close">
    <div
      class="p-4 flex flex-col gap-3 text-sm text-gray-800 dark:text-gray-200"
      :style="{ width: texts ? '40rem' : '24rem', maxWidth: '100%' }"
    >
      <template v-if="!texts">
        <div>
          <p class="text-lg font-semibold">{{ productName }}</p>
          <p class="text-gray-600 dark:text-gray-500">{{ version }}</p>
        </div>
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
import { PRODUCT_NAME, REPO_URL } from 'utils/brand';
import { defineComponent } from 'vue';
import Modal from './Modal.vue';

/** Written into the built app by build/scripts/thirdPartyNotices.mjs. */
const LEGAL_FILES = ['NOTICE', 'LICENSE', 'THIRD_PARTY_NOTICES'];

export default defineComponent({
  components: { Modal },
  props: {
    open: { type: Boolean, default: false },
  },
  emits: ['close'],
  data() {
    return {
      texts: '',
      productName: PRODUCT_NAME,
      linkClass:
        'self-start border-b border-transparent hover:border-current font-medium',
    };
  },
  computed: {
    version(): string {
      return fyo.store.appVersion;
    },
  },
  methods: {
    close() {
      this.texts = '';
      this.$emit('close');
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
