import ChartOfAccounts from 'src/pages/ChartOfAccounts.vue';
import CommonForm from 'src/pages/CommonForm/CommonForm.vue';
import Dashboard from 'src/pages/Dashboard/Dashboard.vue';
import Gstr2bReconciliation from 'src/pages/Gstr2bReconciliation.vue';
import ImsActions from 'src/pages/ImsActions.vue';
import GetStarted from 'src/pages/GetStarted.vue';
import EDocumentsExport from 'src/pages/EDocumentsExport.vue';
import BankReconciliation from 'src/pages/BankReconciliation.vue';
import ImportFromTally from 'src/pages/ImportFromTally.vue';
import ImportWizard from 'src/pages/ImportWizard.vue';
import ListView from 'src/pages/ListView/ListView.vue';
import PrintView from 'src/pages/PrintView/PrintView.vue';
import ReportPrintView from 'src/pages/PrintView/ReportPrintView.vue';
import QuickEditForm from 'src/pages/QuickEditForm.vue';
import Report from 'src/pages/Report.vue';
import Settings from 'src/pages/Settings/Settings.vue';
import { can } from 'src/utils/session';
import TemplateBuilder from 'src/pages/TemplateBuilder/TemplateBuilder.vue';
import BillDesigner from 'src/pages/BillDesigner.vue';
import CustomizeForm from 'src/pages/CustomizeForm/CustomizeForm.vue';
import POS from 'src/pages/POS/POS.vue';
import type { HistoryState } from 'vue-router';
import { createRouter, createWebHistory, RouteRecordRaw } from 'vue-router';
import { fyo } from './initFyo';
import {
  canOpenPointOfSale,
  isRetailSchema,
  showRetailFeatures,
} from './utils/retailFeatures';
import { historyState } from './utils/refs';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: Dashboard,
  },
  {
    path: '/get-started',
    component: GetStarted,
  },
  {
    path: `/edit/:schemaName/:name`,
    name: `CommonForm`,
    components: {
      default: CommonForm,
      edit: QuickEditForm,
    },
    props: {
      default: (route) => ({
        schemaName: route.params.schemaName,
        name: route.params.name,
      }),
      edit: (route) => route.query,
    },
  },
  {
    path: '/list/:schemaName/:pageTitle?',
    name: 'ListView',
    components: {
      default: ListView,
      edit: QuickEditForm,
    },
    props: {
      default: (route) => {
        const { schemaName } = route.params;
        const pageTitle = route.params.pageTitle ?? '';

        const filters = {};
        const filterString = route.query.filters;
        if (typeof filterString === 'string') {
          Object.assign(filters, JSON.parse(filterString));
        }

        return {
          schemaName,
          filters,
          pageTitle,
        };
      },
      edit: (route) => route.query,
    },
  },
  {
    path: '/print/:schemaName/:name',
    name: 'PrintView',
    component: PrintView,
    props: true,
  },
  {
    path: '/report-print/:reportName',
    name: 'ReportPrintView',
    component: ReportPrintView,
    props: true,
  },
  {
    path: '/report/:reportClassName',
    name: 'Report',
    component: Report,
    props: true,
  },
  {
    path: '/chart-of-accounts',
    name: 'Chart Of Accounts',
    components: {
      default: ChartOfAccounts,
      edit: QuickEditForm,
    },
    props: {
      default: true,
      edit: (route) => route.query,
    },
  },
  {
    path: '/import-wizard',
    name: 'Import Wizard',
    component: ImportWizard,
  },
  {
    path: '/gstr-2b-reconciliation',
    name: 'GSTR-2B Reconciliation',
    component: Gstr2bReconciliation,
  },
  {
    path: '/ims',
    name: 'Invoice Management (IMS)',
    component: ImsActions,
  },
  {
    path: '/gstr-9c',
    name: 'GSTR-9C',
    component: () => import('src/pages/Gstr9c.vue'),
  },
  {
    path: '/group-accounts',
    name: 'Group Accounts',
    component: () => import('src/pages/GroupAccounts.vue'),
  },
  {
    path: '/import-from-tally',
    name: 'Import from Tally',
    component: ImportFromTally,
  },
  {
    path: '/export-to-tally',
    name: 'Export to Tally',
    component: () => import('src/pages/TallyExport.vue'),
  },
  {
    path: '/import-from-busy',
    name: 'Import from Busy',
    component: ImportFromTally,
    props: { source: 'busy' },
  },
  {
    path: '/scan-bill',
    name: 'Scan Bill',
    component: () => import('src/pages/Assist/ScanBill.vue'),
  },
  {
    path: '/voice-entry',
    name: 'Voice Entry',
    component: () => import('src/pages/Assist/VoiceEntry.vue'),
  },
  {
    path: '/e-documents',
    name: 'E-invoice and E-way Bill',
    component: EDocumentsExport,
  },
  {
    path: '/forex-revaluation',
    name: 'Forex Revaluation',
    component: () => import('src/pages/ForexRevaluation.vue'),
  },
  {
    path: '/tds-return',
    name: 'TDS Return (Form 140)',
    component: () => import('src/pages/Form140Export.vue'),
  },
  {
    path: '/tcs-return',
    name: 'TCS Return (Form 143)',
    component: () => import('src/pages/Form140Export.vue'),
    props: { form: '143' },
  },
  {
    path: '/salary-tds-return',
    name: 'Salary TDS Return (Form 138)',
    component: () => import('src/pages/Form140Export.vue'),
    props: { form: '138' },
  },
  {
    path: '/payslips',
    name: 'Payslips',
    component: () => import('src/pages/Payslips.vue'),
  },
  {
    path: '/payroll-files',
    name: 'PF, ESI and Tax',
    component: () => import('src/pages/PayrollFiles.vue'),
  },
  {
    path: '/bank-reconciliation',
    name: 'Bank Reconciliation',
    component: BankReconciliation,
  },
  {
    path: '/barcode-labels',
    name: 'Barcode Labels',
    component: () => import('src/pages/BarcodeLabels.vue'),
  },
  {
    path: '/bill-designer',
    name: 'Bill Designer',
    component: BillDesigner,
  },
  {
    path: '/template-builder/:name',
    name: 'Template Builder',
    component: TemplateBuilder,
    props: true,
  },
  {
    path: '/customize-form',
    name: 'Customize Form',
    component: CustomizeForm,
  },
  {
    path: '/settings',
    name: 'Settings',
    components: {
      default: Settings,
      edit: QuickEditForm,
    },
    props: {
      default: true,
      edit: (route) => route.query,
    },
  },
  {
    path: '/pos',
    name: 'Point of Sale',
    components: {
      default: POS,
      edit: QuickEditForm,
    },
    props: {
      default: true,
      edit: (route) => route.query,
    },
  },
];

const router = createRouter({ routes, history: createWebHistory() });

// The backend enforces roles; this keeps people off pages they cannot use.
router.beforeEach((to) => {
  const { path } = to;
  if (
    (path.startsWith('/settings') && !can('settings')) ||
    (path.startsWith('/import-wizard') && !can('import')) ||
    ((path.startsWith('/report/') || path === '/group-accounts') &&
      !can('reports'))
  ) {
    return '/';
  }

  if (to.name === 'Point of Sale' && !canOpenPointOfSale(fyo)) {
    return '/';
  }

  if (showRetailFeatures(fyo)) {
    return;
  }

  if (isRetailSchema(to.params.schemaName)) {
    return '/';
  }

  if (isRetailSchema(to.query.schemaName) || isRetailSchema(to.query.tab)) {
    return { path: to.path, hash: to.hash };
  }
});

router.afterEach(({ fullPath }) => {
  const state = history.state as HistoryState;
  historyState.forward = !!state.forward;
  historyState.back = !!state.back;

  if (fullPath.includes('index.html')) {
    return;
  }

  localStorage.setItem('lastRoute', fullPath);
});

export default router;
