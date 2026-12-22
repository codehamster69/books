<template>
  <div class="p-4 flex flex-col gap-4" data-testid="users-panel">
    <!-- No users yet: offer to require sign-in -->
    <template v-if="!session.hasUsers">
      <p class="text-base text-gray-700 dark:text-gray-300">
        {{
          t`Anyone who opens this file can use it. Add an Admin to require sign-in.`
        }}
      </p>
      <form
        class="flex flex-col gap-4 max-w-sm"
        data-testid="first-admin-form"
        @submit.prevent="addFirstAdmin"
      >
        <LabeledInput
          v-model="form.username"
          :label="t`Admin username`"
          data-testid="user-username"
        />
        <LabeledInput
          v-model="form.displayName"
          :label="t`Display name`"
          data-testid="user-display-name"
        />
        <LabeledInput
          v-model="form.password"
          type="password"
          :label="t`Password`"
          autocomplete="new-password"
          data-testid="user-password"
        />
        <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
          {{ error }}
        </p>
        <div>
          <Button
            type="primary"
            :disabled="busy || !form.username || !form.password"
            data-testid="user-save"
            >{{ t`Add Admin` }}</Button
          >
        </div>
      </form>
    </template>

    <!-- User list -->
    <template v-else>
      <div class="flex items-center justify-between">
        <p class="text-base text-gray-700 dark:text-gray-300">
          {{ t`Users who can sign in to this company.` }}
        </p>
        <Button type="primary" data-testid="add-user" @click="openAdd">{{
          t`Add user`
        }}</Button>
      </div>
      <p v-if="error && !modal" class="text-sm text-red-600 dark:text-red-400">
        {{ error }}
      </p>
      <table
        class="w-full text-base dark:text-gray-200"
        data-testid="user-list"
      >
        <thead>
          <tr
            class="
              text-start text-sm text-gray-600
              dark:text-gray-400
              border-b border-line
            "
          >
            <th class="text-start py-2 font-normal">{{ t`Username` }}</th>
            <th class="text-start py-2 font-normal">{{ t`Display name` }}</th>
            <th class="text-start py-2 font-normal">{{ t`Role` }}</th>
            <th class="text-start py-2 font-normal">{{ t`Active` }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="u of users"
            :key="u.username"
            class="border-b border-line"
            :data-testid="`user-row-${u.username}`"
          >
            <td class="py-2">{{ u.username }}</td>
            <td class="py-2">{{ u.displayName }}</td>
            <td class="py-2">{{ u.role }}</td>
            <td class="py-2">{{ u.active ? t`Yes` : t`No` }}</td>
            <td class="py-2 text-end whitespace-nowrap">
              <button class="link me-4" @click="openEdit(u)">
                {{ t`Edit` }}
              </button>
              <button class="link" @click="openReset(u)">
                {{ t`Reset password` }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Custom roles -->
      <div class="flex items-center justify-between mt-4">
        <p class="text-base text-gray-700 dark:text-gray-300">
          {{
            t`Custom roles: choose what a role may enter and whether it may submit or see reports.`
          }}
        </p>
        <Button data-testid="add-role" @click="openRole(null)">{{
          t`Add role`
        }}</Button>
      </div>
      <table
        v-if="customRoles.length"
        class="w-full text-base dark:text-gray-200"
        data-testid="role-list"
      >
        <tbody>
          <tr
            v-for="r of customRoles"
            :key="r.name"
            class="border-b border-line"
          >
            <td class="py-2">{{ r.name }}</td>
            <td class="py-2 text-sm text-gray-600 dark:text-gray-400">
              {{ describeRole(r) }}
            </td>
            <td class="py-2 text-end whitespace-nowrap">
              <button class="link me-4" @click="openRole(r)">
                {{ t`Edit` }}
              </button>
              <button class="link" @click="removeRole(r)">
                {{ t`Delete` }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </template>

    <!-- Add / edit custom role -->
    <Modal :open-modal="modal === 'role'" @closemodal="closeModal">
      <form
        class="w-form p-4 flex flex-col gap-4"
        data-testid="role-form"
        @submit.prevent="saveRole"
      >
        <h2 class="text-xl font-semibold dark:text-gray-25">
          {{ editingRole ? t`Edit role` : t`Add role` }}
        </h2>
        <LabeledInput
          v-model="roleForm.name"
          :label="t`Role name`"
          :disabled="!!editingRole"
          data-testid="role-name"
        />
        <fieldset class="flex flex-col gap-1 text-base dark:text-gray-200">
          <legend class="text-sm text-gray-600 dark:text-gray-400 mb-1">
            {{ t`May create and edit` }}
          </legend>
          <div class="grid grid-cols-2 gap-1">
            <label
              v-for="d of customRoleDoctypes"
              :key="d"
              class="flex items-center gap-2"
            >
              <input v-model="roleForm.doctypes" type="checkbox" :value="d" />
              {{ doctypeLabel(d) }}
            </label>
          </div>
        </fieldset>
        <label class="flex items-center gap-2 text-base dark:text-gray-200">
          <input v-model="roleForm.canSubmit" type="checkbox" />
          {{ t`May submit and cancel them` }}
        </label>
        <label class="flex items-center gap-2 text-base dark:text-gray-200">
          <input v-model="roleForm.reports" type="checkbox" />
          {{ t`May see reports` }}
        </label>
        <p class="text-sm text-gray-600 dark:text-gray-400">
          {{ t`Custom roles never change settings or users.` }}
        </p>
        <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
          {{ error }}
        </p>
        <div class="flex justify-end gap-4">
          <Button @click.prevent="closeModal">{{ t`Cancel` }}</Button>
          <Button type="primary" :disabled="busy || !roleForm.name">{{
            t`Save`
          }}</Button>
        </div>
      </form>
    </Modal>

    <!-- Add / edit user -->
    <Modal :open-modal="modal === 'user'" @closemodal="closeModal">
      <form
        class="w-form p-4 flex flex-col gap-4"
        data-testid="user-form"
        @submit.prevent="saveUser"
      >
        <h2 class="text-xl font-semibold dark:text-gray-25">
          {{ editing ? t`Edit user` : t`Add user` }}
        </h2>
        <LabeledInput
          v-model="form.username"
          :label="t`Username`"
          :disabled="!!editing"
          data-testid="user-username"
        />
        <LabeledInput
          v-model="form.displayName"
          :label="t`Display name`"
          data-testid="user-display-name"
        />
        <LabeledInput
          v-if="!editing"
          v-model="form.password"
          type="password"
          :label="t`Password`"
          autocomplete="new-password"
          data-testid="user-password"
        />
        <label class="block text-sm text-gray-600 dark:text-gray-400">
          {{ t`Role` }}
          <select
            v-model="form.role"
            class="
              block
              w-full
              mt-1
              px-3
              h-8
              text-base
              field-box
              bg-transparent
              text-gray-900
              dark:text-gray-25
            "
            data-testid="user-role"
          >
            <option v-for="r of allRoles" :key="r" :value="r">{{ r }}</option>
          </select>
        </label>
        <label
          v-if="editing && editing.username !== session.user?.username"
          class="flex items-center gap-2 text-base dark:text-gray-200"
        >
          <input
            v-model="form.active"
            type="checkbox"
            data-testid="user-active"
          />
          {{ t`Active (can sign in)` }}
        </label>
        <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
          {{ error }}
        </p>
        <div class="flex justify-end gap-4">
          <Button @click.prevent="closeModal">{{ t`Cancel` }}</Button>
          <Button type="primary" :disabled="busy" data-testid="user-save">{{
            t`Save`
          }}</Button>
        </div>
      </form>
    </Modal>

    <!-- Reset password -->
    <Modal :open-modal="modal === 'reset'" @closemodal="closeModal">
      <form
        class="w-form p-4 flex flex-col gap-4"
        data-testid="reset-form"
        @submit.prevent="savePassword"
      >
        <h2 class="text-xl font-semibold dark:text-gray-25">
          {{ t`Reset password` }}: {{ form.username }}
        </h2>
        <LabeledInput
          v-model="form.password"
          type="password"
          :label="t`New password`"
          autocomplete="new-password"
          data-testid="user-password"
        />
        <p v-if="error" class="text-sm text-red-600 dark:text-red-400">
          {{ error }}
        </p>
        <div class="flex justify-end gap-4">
          <Button @click.prevent="closeModal">{{ t`Cancel` }}</Button>
          <Button type="primary" :disabled="busy" data-testid="user-save">{{
            t`Reset`
          }}</Button>
        </div>
      </form>
    </Modal>
  </div>
</template>
<script lang="ts">
import type { CustomRole, Role, UserInfo } from 'backend/database/users';
import Button from 'src/components/Button.vue';
import LabeledInput from 'src/components/LabeledInput.vue';
import Modal from 'src/components/Modal.vue';
import { fyo } from 'src/initFyo';
import { showToast } from 'src/utils/interactive';
import {
  backendMessage,
  customRoleDoctypes,
  roles,
  session,
  setSession,
} from 'src/utils/session';
import { defineComponent } from 'vue';

const emptyRole = () => ({
  name: '',
  doctypes: [] as string[],
  canSubmit: false,
  reports: false,
});

const emptyForm = () => ({
  username: '',
  displayName: '',
  password: '',
  role: 'Accountant' as Role,
  active: true,
});

export default defineComponent({
  name: 'UsersPanel',
  components: { Button, LabeledInput, Modal },
  emits: ['signed-out'],
  data() {
    return {
      session,
      roles: [...roles] as Role[],
      customRoleDoctypes: customRoleDoctypes.filter(
        (name) => !!fyo.schemaMap[name]
      ),
      customRoles: [] as CustomRole[],
      roleForm: emptyRole(),
      editingRole: null as CustomRole | null,
      users: [] as UserInfo[],
      form: emptyForm(),
      editing: null as UserInfo | null,
      modal: '' as '' | 'user' | 'reset' | 'role',
      error: '',
      busy: false,
    };
  },
  computed: {
    allRoles(): Role[] {
      return [...this.roles, ...this.customRoles.map((r) => r.name)];
    },
  },
  async mounted() {
    await this.load();
  },
  methods: {
    async load() {
      if (!session.hasUsers) {
        this.users = [];
        return;
      }

      try {
        this.users = await this.fyo.db.listUsers();
        this.customRoles = await this.fyo.db.listRoles();
      } catch (error) {
        this.error = backendMessage(error);
      }
    },
    openAdd() {
      this.form = emptyForm();
      this.editing = null;
      this.error = '';
      this.modal = 'user';
    },
    openEdit(user: UserInfo) {
      this.form = { ...emptyForm(), ...user };
      this.editing = user;
      this.error = '';
      this.modal = 'user';
    },
    doctypeLabel(schemaName: string) {
      return this.fyo.schemaMap[schemaName]?.label ?? schemaName;
    },
    describeRole(role: CustomRole) {
      const parts = [
        role.doctypes.length
          ? role.doctypes.map((d) => this.doctypeLabel(d)).join(', ')
          : this.t`View only`,
      ];
      if (role.canSubmit) {
        parts.push(this.t`submits`);
      }
      if (role.reports) {
        parts.push(this.t`reports`);
      }
      return parts.join('; ');
    },
    openRole(role: CustomRole | null) {
      this.roleForm = role
        ? { ...role, doctypes: [...role.doctypes] }
        : emptyRole();
      this.editingRole = role;
      this.error = '';
      this.modal = 'role';
    },
    async saveRole() {
      const done = await this.run(async () => {
        await this.fyo.db.saveRole({ ...this.roleForm });
      });
      if (done) {
        this.closeModal();
        await this.load();
      }
    },
    async removeRole(role: CustomRole) {
      const done = await this.run(async () => {
        await this.fyo.db.deleteRole(role.name);
      });
      if (done) {
        await this.load();
      }
    },
    openReset(user: UserInfo) {
      this.form = { ...emptyForm(), username: user.username };
      this.error = '';
      this.modal = 'reset';
    },
    closeModal() {
      this.modal = '';
      this.error = '';
    },
    async run(action: () => Promise<void>): Promise<boolean> {
      this.busy = true;
      this.error = '';
      try {
        await action();
        return true;
      } catch (error) {
        this.error = backendMessage(error);
        return false;
      } finally {
        this.busy = false;
      }
    },
    async addFirstAdmin() {
      const done = await this.run(async () => {
        await this.fyo.db.addUser({ ...this.form, role: 'Admin' });
        // The new Admin is signed in, so the company stays open.
        setSession(await this.fyo.db.authStatus());
      });
      if (done) {
        this.form = emptyForm();
        showToast({ type: 'success', message: this.t`Admin added` });
        await this.load();
      }
    },
    async saveUser() {
      const { username, displayName, password, role, active } = this.form;
      const done = await this.run(async () => {
        if (this.editing) {
          await this.fyo.db.updateUser(username, { displayName, role, active });
          setSession(await this.fyo.db.authStatus());
        } else {
          await this.fyo.db.addUser({ username, displayName, password, role });
        }
      });
      if (done) {
        this.closeModal();
        await this.load();
      }
    },
    async savePassword() {
      const done = await this.run(async () => {
        await this.fyo.db.resetPassword(this.form.username, this.form.password);
      });
      if (done) {
        showToast({ type: 'success', message: this.t`Password reset` });
        this.closeModal();
      }
    },
  },
});
</script>
