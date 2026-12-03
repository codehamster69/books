<template>
  <div
    class="p-4 flex flex-col gap-4 text-base dark:text-gray-200"
    data-testid="licence-panel"
  >
    <p
      v-if="status"
      :class="
        status.writable
          ? 'text-gray-700 dark:text-gray-300'
          : 'text-red-600 dark:text-red-400'
      "
      data-testid="licence-summary"
    >
      {{ summary }}
    </p>

    <dl
      v-if="status?.licence"
      class="grid gap-x-4 gap-y-1 max-w-md"
      style="grid-template-columns: auto 1fr"
    >
      <dt class="text-gray-600 dark:text-gray-400">{{ t`Licensed to` }}</dt>
      <dd>{{ status.licence.name }}</dd>
      <dt class="text-gray-600 dark:text-gray-400">{{ t`Email` }}</dt>
      <dd>{{ status.licence.email }}</dd>
      <dt class="text-gray-600 dark:text-gray-400">{{ t`Plan` }}</dt>
      <dd>{{ status.licence.plan }}</dd>
      <dt class="text-gray-600 dark:text-gray-400">{{ t`Valid until` }}</dt>
      <dd>{{ status.licence.expires ?? t`No end date` }}</dd>
    </dl>

    <p v-if="status?.keyError" class="text-sm text-red-600 dark:text-red-400">
      {{ t`The saved key was not accepted: ${status.keyError}` }}
    </p>

    <form
      v-if="status && status.state !== 'unenforced'"
      class="flex flex-col gap-2 max-w-lg"
      @submit.prevent="activate"
    >
      <label for="licence-key" class="text-sm text-gray-600 dark:text-gray-400">
        {{ status.licence ? t`Replace with a new key` : t`Licence key` }}
      </label>
      <textarea
        id="licence-key"
        v-model="key"
        rows="4"
        spellcheck="false"
        class="
          font-mono
          text-sm
          p-2
          rounded
          border
          dark:border-gray-800
          bg-transparent
          outline-none
          focus:border-gray-400
        "
        :placeholder="
          t`Paste the key from your purchase email (starts with LEDRA1.)`
        "
        data-testid="licence-key-input"
      />
      <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <div class="flex gap-2">
        <Button
          type="primary"
          :disabled="busy || !key.trim()"
          data-testid="licence-activate"
          >{{ t`Activate` }}</Button
        >
        <Button v-if="buyUrl" @click="buy">{{ t`Buy a licence` }}</Button>
        <Button
          v-if="status.licence"
          :disabled="busy"
          data-testid="licence-remove"
          @click="remove"
          >{{ t`Remove key` }}</Button
        >
      </div>
    </form>

    <p class="text-sm text-gray-600 dark:text-gray-400">
      {{
        t`Without a licence your books stay safe and read-only: you can always open, view, print and export them.`
      }}
    </p>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import { showToast } from 'src/utils/interactive';
import {
  activateLicence,
  licence,
  licenceSummary,
  refreshLicence,
  removeLicence,
} from 'src/utils/licence';
import { LICENCE_BUY_URL } from 'utils/licence/keys';
import type { LicenceStatus } from 'utils/licence';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'LicencePanel',
  components: { Button },
  data() {
    return {
      licence,
      key: '',
      error: '',
      busy: false,
      buyUrl: LICENCE_BUY_URL,
    };
  },
  computed: {
    status(): LicenceStatus | null {
      return this.licence.status;
    },
    summary(): string {
      return licenceSummary(this.status);
    },
  },
  async mounted() {
    await refreshLicence();
  },
  methods: {
    async activate() {
      this.busy = true;
      this.error = '';
      try {
        const error = await activateLicence(this.key);
        if (error) {
          this.error = error;
          return;
        }
        this.key = '';
        showToast({ type: 'success', message: this.t`Licence activated` });
      } finally {
        this.busy = false;
      }
    },
    async remove() {
      this.busy = true;
      try {
        await removeLicence();
      } finally {
        this.busy = false;
      }
    },
    buy() {
      ipc.openExternalUrl(this.buyUrl);
    },
  },
});
</script>
