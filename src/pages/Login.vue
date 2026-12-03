<template>
  <div
    class="flex-1 flex justify-center items-center bg-gray-25 dark:bg-gray-900"
    :class="{ 'window-drag': platform !== 'Windows' }"
  >
    <form
      class="
        w-full w-form
        shadow-lg
        rounded-lg
        border
        dark:border-gray-800
        bg-white
        dark:bg-gray-875
        window-no-drag
      "
      data-testid="login-form"
      @submit.prevent="submit"
    >
      <div class="px-4 py-4">
        <h1 class="text-2xl font-semibold select-none dark:text-gray-25">
          {{ t`Sign in` }}
        </h1>
        <p
          class="
            text-gray-600
            dark:text-gray-400
            text-base
            select-none
            truncate
          "
          data-testid="login-company"
          :title="dbPath"
        >
          {{ companyFile }}
        </p>
      </div>

      <hr class="dark:border-gray-800" />

      <div class="p-4 flex flex-col gap-4">
        <LabeledInput
          ref="username"
          v-model="usernameValue"
          :label="t`Username`"
          autocomplete="username"
          data-testid="login-username"
          :disabled="loading"
        />
        <LabeledInput
          v-model="password"
          type="password"
          :label="t`Password`"
          autocomplete="current-password"
          data-testid="login-password"
          :disabled="loading"
        />
        <p
          v-if="error"
          class="text-sm text-red-600 dark:text-red-400"
          data-testid="login-error"
          role="alert"
        >
          {{ error }}
        </p>
      </div>

      <hr class="dark:border-gray-800" />

      <div class="p-4 flex items-center justify-between">
        <button
          type="button"
          class="
            text-sm text-gray-600
            dark:text-gray-400
            hover:text-gray-900
            dark:hover:text-gray-100
            underline
          "
          data-testid="login-back"
          :disabled="loading"
          @click="$emit('back')"
        >
          {{ t`Back` }}
        </button>
        <Button
          type="primary"
          class="w-24"
          data-testid="login-submit"
          :disabled="loading || !usernameValue || !password"
        >
          {{ loading ? t`Signing in...` : t`Sign in` }}
        </Button>
      </div>
    </form>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import LabeledInput from 'src/components/LabeledInput.vue';
import { backendMessage, setSession } from 'src/utils/session';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'Login',
  components: { Button, LabeledInput },
  props: { dbPath: { type: String, default: '' } },
  emits: ['login', 'back'],
  data() {
    return {
      usernameValue: '',
      password: '',
      error: '',
      loading: false,
    };
  },
  computed: {
    companyFile(): string {
      const name = this.dbPath.split(/[\\/]/).pop() ?? '';
      return name.replace(/\.books\.db$|\.db$/, '') || this.dbPath;
    },
  },
  mounted() {
    (
      this.$refs.username as InstanceType<typeof LabeledInput> | undefined
    )?.focus();
  },
  methods: {
    async submit() {
      if (this.loading || !this.usernameValue || !this.password) {
        return;
      }

      this.loading = true;
      this.error = '';
      try {
        await this.fyo.db.login(this.usernameValue, this.password);
        setSession(await this.fyo.db.authStatus());
        this.$emit('login');
      } catch (error) {
        this.error = backendMessage(error);
        this.password = '';
      } finally {
        this.loading = false;
      }
    },
  },
});
</script>
