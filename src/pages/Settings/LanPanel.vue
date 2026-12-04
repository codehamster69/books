<template>
  <div class="p-4 flex flex-col gap-4 text-base dark:text-gray-200">
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
      {{ error }}
    </p>

    <template v-if="status?.remote">
      <p>
        {{
          t`This company is open from ${status.remote.host}:${status.remote.port}. Sharing is managed on that computer.`
        }}
      </p>
    </template>

    <template v-else-if="status?.sharing">
      <p>
        {{
          t`This company is shared on your network. On another computer, choose Shared Company on the start screen and enter:`
        }}
      </p>
      <dl
        class="grid gap-x-4 gap-y-2 max-w-lg"
        style="grid-template-columns: auto 1fr"
      >
        <dt class="text-gray-600 dark:text-gray-400">{{ t`Address` }}</dt>
        <dd>
          {{
            status.sharing.addresses.join(', ') ||
            t`No network found. Connect this computer to the office network.`
          }}
        </dd>
        <dt class="text-gray-600 dark:text-gray-400">{{ t`Port` }}</dt>
        <dd>{{ status.sharing.port }}</dd>
        <dt class="text-gray-600 dark:text-gray-400">
          {{ t`Sharing code` }}
        </dt>
        <dd class="flex gap-2 items-center">
          <span class="font-mono" data-testid="lan-code">{{
            status.sharing.code
          }}</span>
          <button class="text-sm hover:underline" @click="copyCode">
            {{ t`Copy` }}
          </button>
        </dd>
      </dl>

      <div class="flex gap-2">
        <Button :disabled="busy" @click="run(() => ipc.lan.newCode())">{{
          t`New Code`
        }}</Button>
        <Button :disabled="busy" @click="run(() => ipc.lan.stopSharing())">{{
          t`Stop Sharing`
        }}</Button>
      </div>

      <section>
        <h3 class="font-semibold mb-2">{{ t`Connected computers` }}</h3>
        <p
          v-if="!status.sharing.computers.length"
          class="text-sm text-gray-600 dark:text-gray-400"
        >
          {{ t`None right now.` }}
        </p>
        <table v-else class="text-sm">
          <tbody>
            <tr
              v-for="computer of status.sharing.computers"
              :key="computer.client"
              class="border-b dark:border-gray-800 last:border-b-0"
            >
              <td class="py-1 pe-4">{{ computer.name }}</td>
              <td class="py-1 pe-4">
                {{ computer.user ?? t`Not signed in` }}
              </td>
              <td class="py-1 pe-4 text-gray-600 dark:text-gray-400">
                {{ computer.address }}
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>

    <template v-else-if="status">
      <p>
        {{
          t`Let other computers in your office work on this company at the same time. This computer keeps the company file, so keep Ledra open here while others work.`
        }}
      </p>
      <p v-if="status.cannotShare" class="text-gray-600 dark:text-gray-400">
        {{ status.cannotShare }}
      </p>
      <form
        v-else
        class="flex gap-2 items-end"
        @submit.prevent="run(() => ipc.lan.startSharing(port))"
      >
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-gray-600 dark:text-gray-400">{{ t`Port` }}</span>
          <input
            v-model.number="port"
            type="number"
            min="1024"
            max="65535"
            class="
              w-28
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
        <Button type="primary" :disabled="busy">{{
          t`Share on This Network`
        }}</Button>
      </form>
    </template>

    <p class="text-sm text-gray-600 dark:text-gray-400">
      {{
        t`Everyone signs in with their own user, and their role decides what they can change. Requests are encrypted with the sharing code; give it only to people in your office. If your firewall asks, allow Ledra on private networks.`
      }}
    </p>
  </div>
</template>
<script lang="ts">
import Button from 'src/components/Button.vue';
import { showToast } from 'src/utils/interactive';
import { LanStatus, unwrap } from 'src/utils/lan';
import { BackendResponse } from 'utils/ipc/types';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'LanPanel',
  components: { Button },
  data() {
    return {
      status: null as LanStatus | null,
      port: 47820,
      busy: false,
      error: '',
      timer: undefined as ReturnType<typeof setInterval> | undefined,
      ipc,
    };
  },
  async mounted() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), 5000);
  },
  unmounted() {
    clearInterval(this.timer);
  },
  methods: {
    async refresh() {
      try {
        this.status = await unwrap<LanStatus>(ipc.lan.status());
        if (this.status.sharing) {
          this.port = this.status.sharing.port;
        }
      } catch (error) {
        this.error = (error as Error).message;
      }
    },
    async run(action: () => Promise<BackendResponse>) {
      this.busy = true;
      this.error = '';
      try {
        this.status = await unwrap<LanStatus>(action());
      } catch (error) {
        this.error = (error as Error).message;
      } finally {
        this.busy = false;
      }
    },
    async copyCode() {
      const code = this.status?.sharing?.code;
      if (!code) {
        return;
      }
      await navigator.clipboard.writeText(code);
      showToast({ type: 'success', message: this.t`Sharing code copied` });
    },
  },
});
</script>
