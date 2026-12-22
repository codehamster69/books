<template>
  <div class="p-4 flex flex-col gap-4 max-w-lg" data-testid="email-panel">
    <p class="text-base text-gray-700 dark:text-gray-300">
      {{
        t`Send bills from your own email account. The password is stored encrypted on this computer only.`
      }}
    </p>

    <div class="flex flex-wrap gap-2">
      <Button
        v-for="preset of presets"
        :key="preset.label"
        class="text-xs"
        @click="applyPreset(preset)"
      >
        {{ preset.label }}
      </Button>
    </div>
    <p v-if="hint" class="text-sm text-gray-600 dark:text-gray-400">
      {{ hint }}
    </p>

    <form class="flex flex-col gap-4" @submit.prevent="save">
      <div class="grid grid-cols-3 gap-4">
        <LabeledInput
          v-model="form.host"
          class="col-span-2"
          :label="t`SMTP server`"
          data-testid="smtp-host"
        />
        <LabeledInput v-model="form.port" :label="t`Port`" />
      </div>
      <label
        class="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400"
      >
        <input v-model="form.secure" type="checkbox" />
        {{ t`Use SSL (port 465). Leave off for STARTTLS on port 587.` }}
      </label>
      <LabeledInput
        v-model="form.user"
        :label="t`Username (usually your email address)`"
        data-testid="smtp-user"
      />
      <LabeledInput
        v-model="password"
        type="password"
        autocomplete="new-password"
        :label="
          hasPassword
            ? t`Password (saved; type a new one to change it)`
            : t`Password or app password`
        "
        data-testid="smtp-password"
      />
      <LabeledInput v-model="form.fromName" :label="t`From name`" />
      <LabeledInput
        v-model="form.fromEmail"
        :label="t`From email (if different from username)`"
      />

      <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <p v-if="message" class="text-sm text-green-600 dark:text-green-400">
        {{ message }}
      </p>
      <div class="flex gap-4">
        <Button
          type="primary"
          :disabled="busy || !form.host || !form.user"
          data-testid="smtp-save"
        >
          {{ t`Save` }}
        </Button>
        <Button
          :disabled="busy || !form.host || !form.user"
          data-testid="smtp-test"
          @click.prevent="test"
        >
          {{ busy ? t`Checking...` : t`Save and Test Connection` }}
        </Button>
      </div>
    </form>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import LabeledInput from 'src/components/LabeledInput.vue';
import { SmtpPreset, smtpPresets } from 'utils/share';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'EmailPanel',
  components: { Button, LabeledInput },
  data() {
    return {
      presets: smtpPresets,
      form: {
        host: '',
        port: '465',
        secure: true,
        user: '',
        fromName: '',
        fromEmail: '',
      },
      password: '',
      hasPassword: false,
      hint: '',
      error: '',
      message: '',
      busy: false,
    };
  },
  async mounted() {
    const settings = await ipc.getSmtpSettings();
    if (!settings) {
      this.form.fromName =
        (this.fyo.singles.AccountingSettings?.companyName as string) ?? '';
      return;
    }

    const { hasPassword, port, ...rest } = settings;
    this.form = { ...rest, port: String(port) };
    this.hasPassword = hasPassword;
  },
  methods: {
    applyPreset(preset: SmtpPreset) {
      this.form.host = preset.host;
      this.form.port = String(preset.port);
      this.form.secure = preset.secure;
      this.hint = preset.hint;
    },
    async persist() {
      await ipc.saveSmtpSettings(
        { ...this.form, port: Number(this.form.port) || 465 },
        this.password || undefined
      );
      // Changing the server drops the saved password.
      this.hasPassword = !!(await ipc.getSmtpSettings())?.hasPassword;
      this.password = '';
    },
    async save() {
      this.error = '';
      this.message = '';
      this.busy = true;
      try {
        await this.persist();
        this.message = this.t`Email settings saved.`;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy = false;
      }
    },
    async test() {
      this.error = '';
      this.message = '';
      this.busy = true;
      try {
        await this.persist();
        const result = await ipc.testSmtp();
        if (result.ok) {
          this.message = this
            .t`Connected. Ledra can send email from this account.`;
        } else {
          this.error = this.t`Could not connect: ${result.error ?? ''}`;
        }
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy = false;
      }
    },
  },
});
</script>
