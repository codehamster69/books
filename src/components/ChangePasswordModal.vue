<template>
  <Modal :open-modal="open" @closemodal="close">
    <form
      class="w-form p-4 flex flex-col gap-4"
      data-testid="change-password-form"
      @submit.prevent="submit"
    >
      <h2 class="text-xl font-semibold dark:text-gray-25">
        {{ t`Change password` }}
      </h2>
      <LabeledInput
        v-model="current"
        type="password"
        :label="t`Current password`"
        autocomplete="current-password"
        data-testid="current-password"
      />
      <LabeledInput
        v-model="next"
        type="password"
        :label="t`New password`"
        autocomplete="new-password"
        data-testid="new-password"
      />
      <LabeledInput
        v-model="confirm"
        type="password"
        :label="t`Confirm new password`"
        autocomplete="new-password"
        data-testid="confirm-password"
      />
      <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <div class="flex justify-end gap-4">
        <Button @click.prevent="close">{{ t`Cancel` }}</Button>
        <Button type="primary" :disabled="saving">{{ t`Change` }}</Button>
      </div>
    </form>
  </Modal>
</template>
<script lang="ts">
import { backendMessage } from 'src/utils/session';
import { showToast } from 'src/utils/interactive';
import { defineComponent } from 'vue';
import Button from './Button.vue';
import LabeledInput from './LabeledInput.vue';
import Modal from './Modal.vue';

export default defineComponent({
  name: 'ChangePasswordModal',
  components: { Button, LabeledInput, Modal },
  props: { open: Boolean },
  emits: ['close'],
  data() {
    return { current: '', next: '', confirm: '', error: '', saving: false };
  },
  watch: {
    open() {
      this.current = this.next = this.confirm = this.error = '';
    },
  },
  methods: {
    close() {
      this.$emit('close');
    },
    async submit() {
      if (this.next !== this.confirm) {
        this.error = this.t`The new passwords do not match.`;
        return;
      }

      this.saving = true;
      this.error = '';
      try {
        await this.fyo.db.changePassword(this.current, this.next);
        showToast({ type: 'success', message: this.t`Password changed` });
        this.close();
      } catch (error) {
        this.error = backendMessage(error);
      } finally {
        this.saving = false;
      }
    },
  },
});
</script>
