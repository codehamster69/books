<template>
  <div class="flex flex-col w-full h-full">
    <PageHeader
      :title="title"
      :explanation="getReportExplanation(reportClassName)"
    >
      <DropdownWithActions
        v-for="group of groupedActions"
        :key="group.label"
        :icon="false"
        :type="group.type"
        :actions="group.actions"
        class="text-xs"
      >
        {{ group.group }}
      </DropdownWithActions>
      <Button
        ref="printButton"
        :icon="true"
        :title="t`Open Report Print View`"
        @click="routeTo(`/report-print/${reportClassName}`)"
      >
        <feather-icon name="printer" class="w-4 h-4"></feather-icon>
      </Button>
    </PageHeader>

    <ComplianceNotice
      v-if="isGstReport"
      :always-show="true"
      class="mx-4 mt-4"
    />

    <!-- Filters -->
    <div
      v-if="report && report.filters.length"
      class="grid grid-cols-5 gap-4 p-4 border-b border-line"
    >
      <FormControl
        v-for="field in report.filters"
        :key="field.fieldname + '-filter'"
        :border="true"
        size="small"
        :class="[field.fieldtype === 'Check' ? 'self-end' : '']"
        :show-label="true"
        :df="field"
        :value="report.get(field.fieldname)"
        :read-only="loading"
        @change="async (value) => await report?.set(field.fieldname, value)"
      />
    </div>

    <!-- Report Body -->
    <ListReport v-if="report" ref="listReport" :report="report" class="" />
  </div>
</template>
<script lang="ts">
import { t } from 'fyo';
import { DocValue } from 'fyo/core/types';
import { reports } from 'reports';
import { EXCEL_LABEL, getExcelExportAction } from 'reports/commonExporter';
import { Report } from 'reports/Report';
import Button from 'src/components/Button.vue';
import ComplianceNotice from 'src/components/ComplianceNotice.vue';
import FormControl from 'src/components/Controls/FormControl.vue';
import DropdownWithActions from 'src/components/DropdownWithActions.vue';
import PageHeader from 'src/components/PageHeader.vue';
import ListReport from 'src/components/Report/ListReport.vue';
import { fyo } from 'src/initFyo';
import { shortcutsKey } from 'src/utils/injectionKeys';
import { docsPathMap, getReport } from 'src/utils/misc';
import { getReportExplanation } from 'src/utils/plainWords';
import { docsPathRef } from 'src/utils/refs';
import { ActionGroup } from 'src/utils/types';
import { routeTo } from 'src/utils/ui';
import { PropType, computed, defineComponent, inject } from 'vue';

export default defineComponent({
  components: {
    PageHeader,
    FormControl,
    ListReport,
    DropdownWithActions,
    Button,
    ComplianceNotice,
  },
  provide() {
    return {
      report: computed(() => this.report),
    };
  },
  props: {
    reportClassName: {
      type: String as PropType<keyof typeof reports>,
      required: true,
    },
    defaultFilters: {
      type: String,
      default: '{}',
    },
  },
  setup() {
    return { shortcuts: inject(shortcutsKey), getReportExplanation };
  },
  data() {
    return {
      loading: false,
      report: null as null | Report,
    };
  },
  computed: {
    isGstReport(): boolean {
      return /^(GSTR|Gst)/.test(this.reportClassName);
    },
    title() {
      return reports[this.reportClassName]?.title ?? t`Report`;
    },
    groupedActions() {
      const actions = [...(this.report?.getActions() ?? [])];
      if (this.report && !actions.some((a) => a.label === EXCEL_LABEL)) {
        actions.unshift(getExcelExportAction(this.report as Report));
      }
      const actionsMap = actions.reduce((acc, ac) => {
        if (!ac.group) {
          ac.group = 'none';
        }

        acc[ac.group] ??= {
          group: ac.group,
          label: ac.label ?? '',
          type: ac.type ?? 'secondary',
          actions: [],
        };

        acc[ac.group].actions.push(ac);
        return acc;
      }, {} as Record<string, ActionGroup>);

      return Object.values(actionsMap);
    },
  },
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  async activated() {
    docsPathRef.value =
      docsPathMap[this.reportClassName] ?? docsPathMap.Reports!;
    await this.setReportData();

    const filters = this.$route.query as Record<string, DocValue>;
    const validFilters: Record<string, DocValue> = {};

    if (filters.defaultFilters && typeof filters.defaultFilters === 'string') {
      const parsed = JSON.parse(filters.defaultFilters);
      Object.assign(validFilters, parsed);
    }

    for (const [key, value] of Object.entries(filters)) {
      if (key !== 'defaultFilters' && typeof value === 'string') {
        validFilters[key] = value;
      }
    }
    const filterKeys = Object.keys(validFilters);
    for (const key of filterKeys) {
      await this.report?.set(key, validFilters[key]);
    }

    if (filterKeys.length) {
      await this.report?.updateData();
    }

    if (fyo.store.isDevelopment) {
      // @ts-ignore
      window.rep = this;
    }

    const print = async () => {
      await routeTo(`/report-print/${this.reportClassName}`);
    };
    this.shortcuts?.pmod.set(this.reportClassName, ['KeyP'], print);
    this.shortcuts?.alt.set(this.reportClassName, ['KeyP'], print);
    // Tally-style: Up/Down move through rows, Enter opens the voucher or the
    // account's ledger, or folds a group. Esc goes back (Desk.vue).
    type RowKeys = {
      moveSelection(direction: 1 | -1): void;
      openSelection(): unknown;
    };
    const listReport = () => this.$refs.listReport as RowKeys | undefined;
    this.shortcuts?.set(this.reportClassName, ['ArrowDown'], () =>
      listReport()?.moveSelection(1)
    );
    this.shortcuts?.set(this.reportClassName, ['ArrowUp'], () =>
      listReport()?.moveSelection(-1)
    );
    this.shortcuts?.set(this.reportClassName, ['Enter'], () => {
      if (document.activeElement?.closest('button, a, select, textarea')) {
        return;
      }
      void listReport()?.openSelection();
    });
  },
  deactivated() {
    docsPathRef.value = '';
    this.shortcuts?.delete(this.reportClassName);
  },
  methods: {
    routeTo,
    async setReportData() {
      if (this.report === null) {
        this.report = await getReport(this.reportClassName);
      }

      if (!this.report.reportData.length) {
        await this.report.setReportData();
      } else if (this.report.shouldRefresh) {
        await this.report.setReportData(undefined, true);
      }
    },
  },
});
</script>
