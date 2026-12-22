<template>
  <Modal
    class="h-auto w-auto p-5"
    @closemodal="$emit('toggleModal', 'SavedInvoice')"
  >
    <p class="text-center font-semibold dark:text-gray-400">
      {{ t`Invoices` }}
    </p>

    <hr class="mt-2 border-line" />

    <div class="mt-4">
      <input
        v-model="invoiceSearchTerm"
        type="text"
        :placeholder="t`Search by Invoice Name`"
        class="
          w-full
          field-box
          bg-transparent
          px-3
          py-2
          dark:text-white
          focus:outline-none focus:ring-0
        "
        @keyup.enter="handleEnterKey"
      />
    </div>

    <div class="flex justify-around items-center">
      <button
        type="button"
        class="tab w-full h-full mt-2"
        :class="{ 'is-active': savedInvoiceList }"
        @click="savedInvoiceList = true"
      >
        {{ t`Saved` }}
      </button>

      <button
        type="button"
        class="tab w-full h-full mt-2"
        :class="{ 'is-active': !savedInvoiceList }"
        @click="savedInvoiceList = false"
      >
        {{ t`Submitted` }}
      </button>
    </div>

    <Row
      :ratio="ratio"
      class="
        border
        flex
        items-center
        mt-2
        px-2
        w-full
        rounded-t-md
        text-gray-600
        border-line
        dark:text-gray-400
      "
    >
      <div
        v-for="df in tableFields"
        :key="df.fieldname"
        class="flex items-center px-2 py-2 text-lg"
      >
        {{ df.label }}
      </div>
    </Row>

    <div
      v-if="filteredInvoices.length"
      class="overflow-y-auto custom-scroll custom-scroll-thumb2"
      style="height: 55vh; width: min(46rem, 80vw)"
    >
      <Row
        v-for="row in filteredInvoices"
        :key="row.name"
        :ratio="ratio"
        :border="true"
        class="
          row-line
          border-b border-l border-r border-line
          flex
          group
          h-row-mid
          items-center
          justify-center
          px-2
          w-full
        "
        @click="$emit('selectedInvoiceName', row)"
      >
        <FormControl
          v-for="df in tableFields"
          :key="df.fieldname"
          size="large"
          :df="df"
          :value="row[df.fieldname]"
          :read-only="true"
        />
      </Row>
    </div>

    <div class="row-start-6 grid grid-cols-2 gap-4 mt-4">
      <div class="col-span-2">
        <Button
          :background="false"
          class="w-full p-5 border border-line rounded-xl"
          @click="$emit('toggleModal', 'SavedInvoice')"
        >
          <slot>
            <p class="uppercase text-lg font-semibold">
              {{ t`Cancel` }}
            </p>
          </slot>
        </Button>
      </div>
    </div>
  </Modal>
</template>

<script lang="ts">
import Button from 'src/components/Button.vue';
import Modal from 'src/components/Modal.vue';
import Row from 'src/components/Row.vue';
import FormControl from 'src/components/Controls/FormControl.vue';
import { SalesInvoice } from 'models/baseModels/SalesInvoice/SalesInvoice';
import { defineComponent, inject } from 'vue';
import { ModelNameEnum } from 'models/types';
import { Field } from 'schemas/types';
import { Money } from 'pesa';

export default defineComponent({
  name: 'SavedInvoiceModal',
  components: {
    Modal,
    Button,
    FormControl,
    Row,
  },
  props: {
    modalStatus: Boolean,
  },
  emits: ['toggleModal', 'selectedInvoiceName'],
  setup() {
    return {
      sinvDoc: inject('sinvDoc') as SalesInvoice,
    };
  },
  data() {
    return {
      savedInvoiceList: true,
      savedInvoices: [] as SalesInvoice[],
      submittedInvoices: [] as SalesInvoice[],
      invoiceSearchTerm: '',
    };
  },
  computed: {
    ratio() {
      return [1, 1.6, 1, 1];
    },
    tableFields() {
      return [
        {
          fieldname: 'name',
          label: 'Name',
          fieldtype: 'Link',
          target: 'SalesInvoice',
          readOnly: true,
        },
        {
          fieldname: 'party',
          fieldtype: 'Link',
          label: 'Customer',
          target: 'Party',
          placeholder: 'Customer',
          readOnly: true,
        },
        {
          fieldname: 'date',
          label: 'Date',
          fieldtype: 'Date',
          readOnly: true,
        },
        {
          fieldname: 'grandTotal',
          label: 'Grand Total',
          fieldtype: 'Currency',
          readOnly: true,
        },
      ] as Field[];
    },
    filteredInvoices() {
      const invoices = this.savedInvoiceList
        ? this.savedInvoices
        : this.submittedInvoices;
      return invoices.filter((invoice) =>
        (invoice.name as string)
          .toLowerCase()
          .includes(this.invoiceSearchTerm.toLowerCase())
      );
    },
  },
  watch: {
    async modalStatus(newVal) {
      if (newVal) {
        await this.setSavedInvoices();
        await this.setSubmittedInvoices();
      }
    },
  },
  async mounted() {
    await this.setSavedInvoices();
    await this.setSubmittedInvoices();
  },
  async activated() {
    await this.setSavedInvoices();
    await this.setSubmittedInvoices();
  },

  methods: {
    async setSavedInvoices() {
      this.savedInvoices = (await this.fyo.db.getAll(
        ModelNameEnum.SalesInvoice,
        {
          fields: [],
          filters: { isPOS: true, submitted: false },
        }
      )) as SalesInvoice[];
    },
    async setSubmittedInvoices() {
      const invoices = (await this.fyo.db.getAll(ModelNameEnum.SalesInvoice, {
        fields: [],
        filters: { isPOS: true, submitted: true, returnAgainst: null },
      })) as SalesInvoice[];

      this.submittedInvoices = invoices.filter(
        (invoice) => !(invoice.outstandingAmount as Money).isZero()
      );
    },
    async selectedInvoice(row: SalesInvoice) {
      let selectedInvoiceDoc = (await this.fyo.doc.getDoc(
        ModelNameEnum.SalesInvoice,
        row.name
      )) as SalesInvoice;

      this.sinvDoc = selectedInvoiceDoc;
      this.$emit('toggleModal', 'SavedInvoice');
    },
    handleEnterKey() {
      if (this.filteredInvoices.length === 1) {
        this.$emit('selectedInvoiceName', this.filteredInvoices[0]);
      }
    },
  },
});
</script>
