<template>
  <div class="p-4 flex flex-col gap-4 max-w-lg" data-testid="einvoice-panel">
    <p class="text-base text-gray-700 dark:text-gray-300">
      {{
        t`Optional. Generate IRNs and e-way bills straight from Ledra with your own GSP or e-invoice API access. Without it, keep using the JSON file upload on the E-invoice page. Secrets are stored encrypted on this computer only.`
      }}
    </p>
    <p v-if="!gstin" class="text-sm text-red-600 dark:text-red-400">
      {{ t`Add your GSTIN in Settings > General first.` }}
    </p>

    <form v-else class="flex flex-col gap-4" @submit.prevent="save">
      <label class="flex flex-col gap-1 text-sm">
        {{ t`Connect through` }}
        <select
          v-model="form.provider"
          class="
            h-8
            rounded-md
            border
            px-2
            bg-transparent
            dark:border-gray-700 dark:text-gray-100
          "
          data-testid="irp-provider"
        >
          <option value="adaequare">
            {{ t`Adaequare GSP (enriched API)` }}
          </option>
          <option value="nic">
            {{ t`Direct IRP API (or a GSP that passes it through)` }}
          </option>
        </select>
      </label>
      <p class="text-sm text-gray-600 dark:text-gray-400">
        {{ providerHint }}
      </p>
      <label
        class="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400"
      >
        <input v-model="form.sandbox" type="checkbox" />
        {{ t`Sandbox (test) mode: IRNs are not real` }}
      </label>
      <LabeledInput :model-value="gstin" :label="t`GSTIN`" disabled />
      <LabeledInput
        v-model="form.username"
        :label="t`E-invoice API username`"
        data-testid="irp-username"
      />
      <LabeledInput
        v-model="password"
        type="password"
        autocomplete="new-password"
        :label="
          hasPassword
            ? t`E-invoice API password (saved; type a new one to change it)`
            : t`E-invoice API password`
        "
        data-testid="irp-password"
      />
      <LabeledInput
        v-model="form.clientId"
        :label="form.provider === 'nic' ? t`Client ID` : t`GSP app ID`"
        data-testid="irp-client-id"
      />
      <LabeledInput
        v-model="clientSecret"
        type="password"
        autocomplete="new-password"
        :label="
          (form.provider === 'nic' ? t`Client secret` : t`GSP app secret`) +
          (hasClientSecret ? ' ' + t`(saved; type a new one to change it)` : '')
        "
        data-testid="irp-client-secret"
      />
      <template v-if="form.provider === 'nic'">
        <label class="flex flex-col gap-1 text-sm">
          {{ t`IRP public key (contents of the .pem file from the portal)` }}
          <textarea
            v-model="form.publicKey"
            rows="5"
            class="
              rounded-md
              border
              p-2
              bg-transparent
              font-mono
              text-xs
              dark:border-gray-700 dark:text-gray-100
            "
            placeholder="-----BEGIN PUBLIC KEY-----"
          />
        </label>
        <LabeledInput
          v-model="form.baseUrl"
          :label="t`API address (leave blank for the default)`"
          :placeholder="
            form.sandbox
              ? 'https://einv-apisandbox.nic.in'
              : 'https://api.einvoice1.gst.gov.in'
          "
        />
      </template>

      <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <p v-if="message" class="text-sm text-green-600 dark:text-green-400">
        {{ message }}
      </p>
      <div class="flex gap-4">
        <Button
          type="primary"
          :disabled="busy || !canSave"
          data-testid="irp-save"
        >
          {{ t`Save` }}
        </Button>
        <Button
          :disabled="busy || !canSave"
          data-testid="irp-test"
          @click.prevent="test"
        >
          {{ busy ? t`Checking...` : t`Save and Test Login` }}
        </Button>
        <Button v-if="saved" :disabled="busy" @click.prevent="remove">
          {{ t`Remove` }}
        </Button>
      </div>
    </form>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import LabeledInput from 'src/components/LabeledInput.vue';
import { defineComponent } from 'vue';

type Provider = 'adaequare' | 'nic';

export default defineComponent({
  name: 'EInvoicePanel',
  components: { Button, LabeledInput },
  data() {
    return {
      form: {
        provider: 'adaequare' as Provider,
        sandbox: false,
        username: '',
        clientId: '',
        publicKey: '',
        baseUrl: '',
      },
      password: '',
      clientSecret: '',
      hasPassword: false,
      hasClientSecret: false,
      saved: false,
      error: '',
      message: '',
      busy: false,
    };
  },
  computed: {
    gstin(): string {
      return String(this.fyo.singles.AccountingSettings?.gstin ?? '')
        .trim()
        .toUpperCase();
    },
    canSave(): boolean {
      return !!(this.form.username && this.form.clientId);
    },
    providerHint(): string {
      return this.form.provider === 'nic'
        ? this
            .t`For businesses with direct API access on the e-invoice portal (API Registration > Create API User > Through ERP). Use the client ID, secret and public key the portal gives you.`
        : this
            .t`Sign up with Adaequare for e-invoice API access; they give you an app ID and secret. Then create an API user on the e-invoice portal (API Registration > Create API User > Through GSP, choosing Adaequare) and enter it here.`;
    },
  },
  async mounted() {
    if (!this.gstin) return;
    const settings = await ipc.getIrpSettings(this.gstin);
    if (!settings) return;
    this.form = {
      provider: settings.provider,
      sandbox: settings.sandbox,
      username: settings.username,
      clientId: settings.clientId,
      publicKey: settings.publicKey,
      baseUrl: settings.baseUrl,
    };
    this.hasPassword = settings.hasPassword;
    this.hasClientSecret = settings.hasClientSecret;
    this.saved = true;
  },
  methods: {
    async persist() {
      await ipc.saveIrpSettings(
        { ...this.form, gstin: this.gstin },
        {
          password: this.password || undefined,
          clientSecret: this.clientSecret || undefined,
        }
      );
      // Changing the server drops the saved secrets.
      const saved = await ipc.getIrpSettings(this.gstin);
      this.hasPassword = !!saved?.hasPassword;
      this.hasClientSecret = !!saved?.hasClientSecret;
      this.password = '';
      this.clientSecret = '';
      this.saved = true;
    },
    async run(work: () => Promise<void>) {
      this.error = '';
      this.message = '';
      this.busy = true;
      try {
        await work();
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy = false;
      }
    },
    async save() {
      await this.run(async () => {
        await this.persist();
        this.message = this.t`E-invoice API settings saved.`;
      });
    },
    async test() {
      await this.run(async () => {
        await this.persist();
        const result = await ipc.irpAction(this.gstin, { action: 'test' });
        if (result.ok) {
          this.message = this.t`Logged in. Ledra can generate IRNs live now.`;
        } else {
          this.error = this.t`Could not log in: ${result.error}`;
        }
      });
    },
    async remove() {
      await this.run(async () => {
        await ipc.removeIrpSettings(this.gstin);
        this.form.username = '';
        this.form.clientId = '';
        this.form.publicKey = '';
        this.form.baseUrl = '';
        this.hasPassword = false;
        this.hasClientSecret = false;
        this.saved = false;
        this.message = this
          .t`Removed. E-invoices go back to the JSON file upload.`;
      });
    },
  },
});
</script>
