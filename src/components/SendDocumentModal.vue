<template>
  <Modal :open-modal="open" @closemodal="close">
    <form
      class="w-form p-4 flex flex-col gap-4"
      data-testid="send-document-form"
      @submit.prevent="submit"
    >
      <h2 class="text-xl font-semibold dark:text-gray-25">
        {{ mode === 'email' ? t`Send by Email` : t`Send on WhatsApp` }}
      </h2>

      <template v-if="mode === 'email'">
        <p
          v-if="!emailReady"
          class="text-sm text-orange-600 dark:text-orange-400"
        >
          {{
            t`Email is not set up yet. Add your email account in Settings > Email first.`
          }}
        </p>
        <LabeledInput v-model="to" :label="t`To`" data-testid="send-to" />
        <LabeledInput v-model="cc" :label="t`Cc (optional)`" />
        <LabeledInput v-model="subject" :label="t`Subject`" />
      </template>
      <LabeledInput
        v-else
        v-model="phone"
        :label="t`WhatsApp number (leave empty to pick a chat)`"
        data-testid="send-phone"
      />

      <label class="block text-sm text-gray-600 dark:text-gray-400">
        {{ t`Message` }}
        <textarea
          v-model="message"
          rows="7"
          class="
            block
            w-full
            mt-1
            p-2
            text-base
            rounded-md
            border
            bg-transparent
            text-gray-900
            dark:text-gray-25 dark:border-gray-800
            focus:outline-none focus:border-gray-500
          "
        />
      </label>

      <p class="text-sm text-gray-600 dark:text-gray-400">
        {{
          mode === 'email'
            ? t`The bill is attached as a PDF.`
            : t`WhatsApp opens with this message. The PDF is saved and its folder opens, so you can drag it into the chat.`
        }}
      </p>
      <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <div class="flex justify-end gap-4">
        <Button @click.prevent="close">{{ t`Cancel` }}</Button>
        <Button
          type="primary"
          :disabled="busy || (mode === 'email' && !emailReady)"
          data-testid="send-submit"
        >
          {{
            busy ? t`Sending...` : mode === 'email' ? t`Send` : t`Open WhatsApp`
          }}
        </Button>
      </div>
    </form>
  </Modal>
</template>
<script lang="ts">
import { Doc } from 'fyo/model/doc';
import { Money } from 'pesa';
import { ModelNameEnum } from 'models/types';
import { showToast } from 'src/utils/interactive';
import {
  defaultEmailBody,
  defaultEmailSubject,
  defaultWhatsAppText,
  fillTemplate,
  getWhatsAppUrl,
  parseEmailList,
  ShareVars,
} from 'utils/share';
import { defineComponent, PropType } from 'vue';
import Button from './Button.vue';
import LabeledInput from './LabeledInput.vue';
import Modal from './Modal.vue';

export type PrintedDocument = {
  /** Full HTML document of the print, as used for Save as PDF. */
  getHtml: () => string | null;
  width: number;
  height: number;
};

export default defineComponent({
  name: 'SendDocumentModal',
  components: { Button, LabeledInput, Modal },
  props: {
    open: { type: Boolean, default: false },
    mode: { type: String as PropType<'email' | 'whatsapp'>, default: 'email' },
    doc: { type: Object as PropType<Doc | null>, default: null },
    printed: {
      type: Object as PropType<PrintedDocument | null>,
      default: null,
    },
  },
  emits: ['close'],
  data() {
    return {
      to: '',
      cc: '',
      subject: '',
      phone: '',
      message: '',
      error: '',
      busy: false,
      emailReady: true,
    };
  },
  watch: {
    async open(value: boolean) {
      if (value) {
        await this.prefill();
      }
    },
  },
  methods: {
    close() {
      this.error = '';
      this.$emit('close');
    },
    async getVars(): Promise<{
      vars: ShareVars;
      email: string;
      phone: string;
    }> {
      const doc = this.doc!;
      const fyo = doc.fyo;
      let email = '';
      let phone = '';
      if (doc.party) {
        const party = (await fyo.db.get(
          ModelNameEnum.Party,
          doc.party as string,
          ['email', 'phone'] as never
        )) as { email?: string; phone?: string };
        email = party.email ?? '';
        phone = party.phone ?? '';
      }

      const money = (value: unknown) =>
        value instanceof Money ? fyo.format(value, ModelNameEnum.Currency) : '';
      const outstanding = doc.outstandingAmount as Money | undefined;
      const grandTotal = (doc.grandTotal ?? doc.amount) as Money | undefined;
      const due =
        doc.submitted &&
        outstanding &&
        !outstanding.isZero() &&
        grandTotal &&
        !outstanding.eq(grandTotal)
          ? money(outstanding)
          : '';

      const vars: ShareVars = {
        company:
          (fyo.singles.PrintSettings?.companyName as string) ||
          (fyo.singles.AccountingSettings?.companyName as string) ||
          '',
        party: (doc.party as string) || '',
        docType: doc.schema.label ?? doc.schemaName,
        docName: doc.name ?? '',
        date: doc.date ? fyo.format(doc.date, 'Date') : '',
        amount: money(grandTotal),
        due,
        dueLine: due ? ` Amount due: ${due}.` : '',
      };

      return { vars, email, phone };
    },
    async prefill() {
      this.error = '';
      if (!this.doc) {
        return;
      }

      const { vars, email, phone } = await this.getVars();
      this.to = email;
      this.cc = '';
      this.phone = phone;
      if (this.mode === 'email') {
        this.subject = fillTemplate(defaultEmailSubject, vars);
        this.message = fillTemplate(defaultEmailBody, vars);
        const settings = await ipc.getSmtpSettings();
        this.emailReady = !!settings?.host && settings.hasPassword;
      } else {
        this.message = fillTemplate(defaultWhatsAppText, vars);
      }
    },
    getAttachment() {
      const html = this.printed?.getHtml();
      if (!html || !this.doc) {
        throw new Error(this.t`The print preview is not ready yet.`);
      }

      return {
        filename: `${this.doc.schema.label ?? this.doc.schemaName} ${
          this.doc.name ?? ''
        }`,
        html,
        width: this.printed!.width,
        height: this.printed!.height,
      };
    },
    async submit() {
      this.error = '';
      this.busy = true;
      try {
        if (this.mode === 'email') {
          await this.sendEmail();
        } else {
          await this.openWhatsApp();
        }
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy = false;
      }
    },
    async sendEmail() {
      const to = parseEmailList(this.to);
      const cc = parseEmailList(this.cc);
      if (!to?.length) {
        throw new Error(this.t`Enter at least one valid email address in To.`);
      }
      if (!cc) {
        throw new Error(this.t`One of the Cc addresses is not valid.`);
      }

      const result = await ipc.sendEmail({
        to,
        cc,
        subject: this.subject,
        text: this.message,
        attachments: [this.getAttachment()],
      });
      if (!result.ok) {
        throw new Error(result.error ?? this.t`Sending failed.`);
      }

      showToast({
        type: 'success',
        message: this.t`Email sent to ${to.join(', ')}`,
      });
      this.close();
    },
    async openWhatsApp() {
      const pdfPath = await ipc.saveSharePdf(this.getAttachment());
      ipc.openExternalUrl(getWhatsAppUrl(this.phone, this.message));
      ipc.showItemInFolder(pdfPath);
      this.close();
    },
  },
});
</script>
