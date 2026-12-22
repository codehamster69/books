<template>
  <div
    class="p-4 flex flex-col gap-3 w-form text-base dark:text-gray-200"
    data-testid="restore-backup"
  >
    <h2 class="text-lg font-semibold">{{ t`Restore from Backup` }}</h2>
    <p class="text-sm text-gray-600 dark:text-gray-400">
      {{
        t`Bring a company back from a copy. It opens as a new company; nothing on this computer is replaced.`
      }}
    </p>

    <div v-if="!source" class="flex flex-col gap-2 items-start">
      <template v-if="status?.driveAvailable">
        <Button v-if="signingIn" @click="cancelSignIn">{{
          t`Cancel sign-in`
        }}</Button>
        <Button
          v-else
          type="primary"
          :disabled="busy"
          data-testid="restore-drive"
          @click="fromDrive"
          >{{
            status.drive && !status.drive.signInNeeded
              ? t`From Google Drive (${status.drive.account})`
              : t`Sign in with Google`
          }}</Button
        >
      </template>
      <Button
        v-for="folder of folders"
        :key="folder.path"
        :disabled="busy"
        :title="folder.path"
        @click="open({ folder: folder.path })"
        >{{ t`From ${folder.name}` }}</Button
      >
      <Button
        :disabled="busy"
        data-testid="restore-folder"
        @click="fromFolder"
        >{{ t`Choose Folder` }}</Button
      >
      <Button :disabled="busy" @click="fromFile">{{
        t`Choose Backup File`
      }}</Button>
      <p v-if="signingIn" class="text-sm text-gray-600 dark:text-gray-400">
        {{ t`Finish signing in to Google in your browser.` }}
      </p>
    </div>

    <template v-else-if="copies">
      <p v-if="!copies.length">{{ t`No backups found here.` }}</p>
      <template v-else>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-gray-600 dark:text-gray-400">{{ t`Company` }}</span>
          <select v-model="folder" :class="inputClass" @change="pickNewest">
            <option v-for="[key, name] of companies" :key="key" :value="key">
              {{ name }}
            </option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-gray-600 dark:text-gray-400">{{
            t`Backup made on`
          }}</span>
          <select v-model="copyId" :class="inputClass" data-testid="copy">
            <option
              v-for="copy of companyCopies"
              :key="copy.id"
              :value="copy.id"
            >
              {{ describe(copy) }}
            </option>
          </select>
        </label>
      </template>
    </template>

    <label v-if="needsPassword" class="flex flex-col gap-1 text-sm">
      <span class="text-gray-600 dark:text-gray-400">{{
        t`Backup password`
      }}</span>
      <input
        v-model="password"
        type="password"
        autocomplete="off"
        :class="inputClass"
        @keydown.enter="restore"
      />
    </label>

    <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">
      {{ error }}
    </p>

    <div class="flex justify-between mt-2">
      <Button :disabled="busy" @click="source ? reset() : $emit('close')">{{
        source ? t`Back` : t`Cancel`
      }}</Button>
      <Button
        v-if="source && (copies?.length || needsPassword)"
        type="primary"
        :disabled="busy || (needsPassword && !password)"
        data-testid="restore-submit"
        @click="restore"
        >{{ busy ? t`Restoring…` : t`Restore` }}</Button
      >
    </div>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import {
  offsite,
  OffsiteCopy,
  OffsiteSource,
  OffsiteStatus,
} from 'src/utils/offsite';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'RestoreBackup',
  components: { Button },
  emits: ['close', 'restored'],
  data() {
    return {
      status: null as OffsiteStatus | null,
      source: null as OffsiteSource | null,
      copies: null as OffsiteCopy[] | null,
      folder: '',
      copyId: '',
      password: '',
      fileIsLocked: false,
      busy: false,
      signingIn: false,
      error: '',
      inputClass:
        'p-2 rounded border dark:border-gray-800 bg-transparent outline-none focus:border-gray-400 dark:bg-gray-850',
    };
  },
  computed: {
    folders(): { name: string; path: string }[] {
      const { folder, suggestions = [] } = this.status ?? {};
      return folder && !suggestions.some(({ path }) => path === folder)
        ? [{ name: folder, path: folder }, ...suggestions]
        : suggestions;
    },
    companies(): Map<string, string> {
      const companies = new Map<string, string>();
      // Newest first, so a renamed company shows its latest name.
      for (const { folder, company } of this.copies ?? []) {
        if (!companies.has(folder)) {
          companies.set(folder, company);
        }
      }
      return companies;
    },
    companyCopies(): OffsiteCopy[] {
      return (this.copies ?? []).filter(({ folder }) => folder === this.folder);
    },
    copy(): OffsiteCopy | undefined {
      return this.copies?.find(({ id }) => id === this.copyId);
    },
    needsPassword(): boolean {
      return this.copy?.encrypted ?? this.fileIsLocked;
    },
  },
  async mounted() {
    await this.attempt(async () => {
      this.status = await offsite('status');
    });
  },
  unmounted() {
    if (this.signingIn) {
      void this.cancelSignIn();
    }
  },
  methods: {
    async attempt(action: () => Promise<void>) {
      this.busy = true;
      this.error = '';
      try {
        await action();
      } catch (error) {
        this.error = (error as Error).message;
      } finally {
        this.busy = false;
      }
    },
    reset() {
      this.source = null;
      this.copies = null;
      this.copyId = '';
      this.password = '';
      this.fileIsLocked = false;
      this.error = '';
    },
    async open(source: OffsiteSource) {
      await this.attempt(async () => {
        this.copies = await offsite<OffsiteCopy[]>('list', source);
        this.source = source;
        this.folder = this.copies[0]?.folder ?? '';
        this.pickNewest();
      });
    },
    pickNewest() {
      this.copyId = this.companyCopies[0]?.id ?? '';
    },
    async fromDrive() {
      if (!this.status?.drive || this.status.drive.signInNeeded) {
        this.signingIn = true;
        await this.attempt(async () => {
          this.status = await offsite('connectDrive');
        });
        this.signingIn = false;
        if (this.error) {
          return;
        }
      }
      await this.open('drive');
    },
    async cancelSignIn() {
      await offsite('cancelSignIn');
    },
    async fromFolder() {
      const folder = await offsite<string | null>('pickFolder');
      if (folder) {
        await this.open({ folder });
      }
    },
    async fromFile() {
      const file = await offsite<string | null>('pickFile');
      if (!file) {
        return;
      }
      this.source = { file };
      this.fileIsLocked = file.endsWith('.enc');
      if (!this.fileIsLocked) {
        await this.restore();
      }
    },
    async restore() {
      await this.attempt(async () => {
        const copy = this.copy && { ...this.copy };
        const source =
          typeof this.source === 'string' ? this.source : { ...this.source };
        const dbPath = await offsite<string>(
          'restore',
          source,
          copy ?? null,
          this.password || undefined
        );
        this.$emit('restored', dbPath);
      });
    },
    describe({ date, size, encrypted }: OffsiteCopy): string {
      const megabytes = (size / (1024 * 1024)).toFixed(1);
      const text = `${this.fyo.format(
        new Date(date),
        'Datetime'
      )} · ${megabytes} MB`;
      return encrypted ? `${text} · ${this.t`Password`}` : text;
    },
  },
});
</script>
