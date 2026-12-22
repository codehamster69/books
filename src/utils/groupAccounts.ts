/** What the Group Accounts page keeps while the app is open. */
import type { ManualElimination } from 'reports/GroupAccounts/consolidate';
import type { GroupFile } from 'reports/GroupAccounts/groupFile';
import { reactive } from 'vue';

export const groupAccounts = reactive<{
  files: { fileName: string; data: GroupFile }[];
  /** This company's figures are read afresh from its books each time. */
  includeThis: boolean;
  from: string;
  to: string;
  off: string[];
  manual: ManualElimination[];
}>({
  files: [],
  includeThis: true,
  from: '',
  to: '',
  off: [],
  manual: [],
});
