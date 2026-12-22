<template>
  <div
    v-if="status"
    class="flex flex-col gap-4 text-sm"
    data-testid="offsite-backup"
  >
    <p class="text-gray-600 dark:text-gray-400">
      {{
        t`Keep a copy of your books away from this computer, so a theft, a failed disk or a virus cannot take them. Ledra makes a new copy every hour while you work, and when you close the company.`
      }}
    </p>
    <p v-if="error" class="text-red-600 dark:text-red-400" role="alert">
      {{ error }}
    </p>

    <!-- Google Drive -->
    <div v-if="status.driveAvailable" class="flex justify-between gap-4">
      <div>
        <div class="font-medium">{{ t`Google Drive` }}</div>
        <template v-if="status.drive">
          <div class="text-gray-600 dark:text-gray-400">
            {{ status.drive.account }}
          </div>
          <div :class="stateClass('drive')">{{ stateText('drive') }}</div>
        </template>
        <div v-else class="text-gray-600 dark:text-gray-400">
          {{
            signingIn
              ? t`Finish signing in to Google in your browser.`
              : t`Ledra can only see the backups it makes, not your other files.`
          }}
        </div>
      </div>
      <div class="flex gap-2 items-start flex-shrink-0">
        <Button v-if="signingIn" @click="cancelSignIn">{{ t`Cancel` }}</Button>
        <template v-else>
          <Button
            v-if="!status.drive || status.drive.signInNeeded"
            type="primary"
            :disabled="busy"
            @click="signIn"
            >{{ t`Sign in with Google` }}</Button
          >
          <Button
            v-if="status.drive"
            :disabled="busy"
            @click="run('disconnectDrive')"
            >{{ t`Turn Off` }}</Button
          >
        </template>
      </div>
    </div>

    <!-- Folder -->
    <div class="flex justify-between gap-4">
      <div class="min-w-0">
        <div class="font-medium">{{ t`Second folder` }}</div>
        <template v-if="status.folder">
          <div class="text-gray-600 dark:text-gray-400 break-all">
            {{ status.folder }}
          </div>
          <div :class="stateClass('folder')">{{ stateText('folder') }}</div>
        </template>
        <div v-else class="text-gray-600 dark:text-gray-400">
          {{
            t`A pen drive, another disk, or the folder of Google Drive, OneDrive or Dropbox on this computer.`
          }}
        </div>
      </div>
      <div class="flex gap-2 items-start flex-wrap justify-end flex-shrink-0">
        <template v-if="!status.folder">
          <Button
            v-for="folder of status.suggestions"
            :key="folder.path"
            :disabled="busy"
            :title="folder.path"
            @click="run('setFolder', folder.path)"
            >{{ folder.name }}</Button
          >
        </template>
        <Button :disabled="busy" @click="pickFolder">{{
          status.folder ? t`Change` : t`Choose Folder`
        }}</Button>
        <Button
          v-if="status.folder"
          :disabled="busy"
          @click="run('setFolder', null)"
          >{{ t`Turn Off` }}</Button
        >
      </div>
    </div>

    <!-- Password -->
    <div v-if="isOn" class="flex justify-between gap-4">
      <div>
        <div class="font-medium">{{ t`Backup password` }}</div>
        <div class="text-gray-600 dark:text-gray-400">
          {{
            status.hasPassword
              ? t`New copies are locked with your password. Nobody can open them without it, not even us.`
              : t`Optional. Without one, anyone who can open your Drive or folder can read the copies.`
          }}
        </div>
      </div>
      <div class="flex gap-2 items-start flex-shrink-0">
        <Button :disabled="busy" @click="openPassword = true">{{
          status.hasPassword ? t`Change` : t`Set Password`
        }}</Button>
        <Button
          v-if="status.hasPassword"
          :disabled="busy"
          @click="run('setPassword', null)"
          >{{ t`Remove` }}</Button
        >
      </div>
    </div>

    <Modal :open-modal="openPassword" @closemodal="closePassword">
      <form
        class="p-4 flex flex-col gap-3 w-form text-base dark:text-gray-200"
        @submit.prevent="savePassword"
      >
        <h2 class="text-lg font-semibold">{{ t`Backup password` }}</h2>
        <p class="text-red-600 dark:text-red-400">
          {{
            t`Write this password down and keep it safe. If you lose it, these backups cannot be opened by anyone.`
          }}
        </p>
        <label
          v-for="(label, key) in {
            password: t`Password`,
            again: t`Repeat password`,
          }"
          :key="key"
          class="flex flex-col gap-1 text-sm"
        >
          <span class="text-gray-600 dark:text-gray-400">{{ label }}</span>
          <input
            v-model="form[key]"
            type="password"
            autocomplete="new-password"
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
        <p v-if="passwordProblem" class="text-sm text-gray-600">
          {{ passwordProblem }}
        </p>
        <div class="flex justify-between">
          <Button @click.prevent="closePassword">{{ t`Cancel` }}</Button>
          <Button
            type="primary"
            :disabled="busy || !form.password || !!passwordProblem"
            >{{ t`Save` }}</Button
          >
        </div>
      </form>
    </Modal>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import Modal from 'src/components/Modal.vue';
import { offsite, OffsiteStatus } from 'src/utils/offsite';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'OffsiteBackup',
  components: { Button, Modal },
  data() {
    return {
      status: null as OffsiteStatus | null,
      error: '',
      busy: false,
      signingIn: false,
      openPassword: false,
      form: { password: '', again: '' },
      timer: undefined as ReturnType<typeof setInterval> | undefined,
    };
  },
  computed: {
    isOn(): boolean {
      return !!this.status?.drive || !!this.status?.folder;
    },
    passwordProblem(): string {
      const { password, again } = this.form;
      if (password && password.length < 8) {
        return this.t`Use at least 8 characters.`;
      }
      return again && password !== again
        ? this.t`The passwords do not match.`
        : password && !again
        ? this.t`Repeat the password.`
        : '';
    },
  },
  async mounted() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), 3000);
  },
  unmounted() {
    clearInterval(this.timer);
  },
  methods: {
    async refresh() {
      try {
        this.status = await offsite('status');
      } catch (error) {
        this.error = (error as Error).message;
      }
    },
    /** Returns whether it worked */
    async run(method: string, ...args: unknown[]): Promise<boolean> {
      this.busy = true;
      this.error = '';
      try {
        this.status = await offsite(method, ...args);
        return true;
      } catch (error) {
        this.error = (error as Error).message;
        return false;
      } finally {
        this.busy = false;
      }
    },
    async signIn() {
      this.signingIn = true;
      await this.run('connectDrive');
      this.signingIn = false;
    },
    async cancelSignIn() {
      await offsite('cancelSignIn');
    },
    async pickFolder() {
      const folder = await offsite<string | null>('pickFolder');
      if (folder) {
        await this.run('setFolder', folder);
      }
    },
    closePassword() {
      this.openPassword = false;
      this.form = { password: '', again: '' };
    },
    async savePassword() {
      if (this.passwordProblem || !this.form.password) {
        return;
      }
      await this.run('setPassword', this.form.password);
      this.closePassword();
    },
    stateText(key: 'drive' | 'folder'): string {
      const { error, safeAt } = this.status?.company[key] ?? {};
      if (error) {
        return error;
      }
      if (this.status?.busy) {
        return this.t`Copying…`;
      }
      return safeAt
        ? this.t`Safe as of ${this.fyo.format(new Date(safeAt), 'Datetime')}`
        : this.t`The first copy is made within a minute.`;
    },
    stateClass(key: 'drive' | 'folder'): string {
      const { error, safeAt } = this.status?.company[key] ?? {};
      return error
        ? 'text-red-600 dark:text-red-400'
        : safeAt
        ? 'text-green-600 dark:text-green-400'
        : 'text-gray-600 dark:text-gray-400';
    },
  },
});
</script>
