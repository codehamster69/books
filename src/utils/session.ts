import type { CustomRole, Role, UserSession } from 'backend/database/users';
import { getImpliedDoctypes, isPayrollDoctype } from 'utils/payrollDoctypes';
import { reactive } from 'vue';

/** Same list as backend/database/users.ts, which the renderer cannot import. */
export const roles: Role[] = ['Admin', 'Accountant', 'Data Entry', 'Viewer'];

/**
 * The signed-in user, for the UI only. The backend enforces the same rules
 * (backend/database/users.ts); this just hides controls that would be refused.
 */
export const session = reactive<{
  hasUsers: boolean;
  user: UserSession | null;
}>({ hasUsers: false, user: null });

export function setSession(status: {
  hasUsers: boolean;
  user: UserSession | null;
}) {
  session.hasUsers = status.hasUsers;
  session.user = status.user ? { ...status.user } : null;
}

export function clearSession() {
  setSession({ hasUsers: false, user: null });
}

export type SessionAction =
  | 'create'
  | 'edit'
  | 'delete'
  | 'submit'
  | 'cancel'
  | 'settings'
  | 'users'
  | 'import'
  | 'setup'
  | 'reports';

const allowed: Record<SessionAction, Role[]> = {
  create: ['Admin', 'Accountant', 'Data Entry'],
  edit: ['Admin', 'Accountant', 'Data Entry'],
  delete: ['Admin', 'Accountant', 'Data Entry'],
  submit: ['Admin', 'Accountant'],
  cancel: ['Admin', 'Accountant'],
  settings: ['Admin'],
  users: ['Admin'],
  import: ['Admin', 'Accountant'],
  setup: ['Admin', 'Accountant', 'Data Entry'],
  reports: ['Admin', 'Accountant', 'Viewer'],
};

/** Mirrors customRoleDoctypes in backend/database/users.ts. */
export const customRoleDoctypes = [
  'SalesInvoice',
  'PurchaseInvoice',
  'Payment',
  'JournalEntry',
  'SalesQuote',
  'SalesOrder',
  'PurchaseOrder',
  'Shipment',
  'PurchaseReceipt',
  'StockMovement',
  'Party',
  'Item',
  'PayRun',
];

/** Mirrors dataEntryVouchers in backend/database/users.ts. */
const dataEntryVouchers = new Set([
  'SalesInvoice',
  'PurchaseInvoice',
  'Payment',
  'JournalEntry',
  'SalesQuote',
  'Shipment',
  'PurchaseReceipt',
  'StockMovement',
]);

/**
 * Companies without users are open to everyone. Pass the doctype for
 * create/edit/delete: Data Entry users may only write the voucher types the
 * backend allows them.
 */
export function can(action: SessionAction, schemaName?: string): boolean {
  if (!session.hasUsers) {
    return true;
  }

  const role = session.user?.role;
  const custom = session.user?.permissions;
  if (role && custom) {
    return canCustom(custom, action, schemaName);
  }
  if (!role || !allowed[action].includes(role)) {
    return false;
  }

  const writes =
    action === 'create' || action === 'edit' || action === 'delete';
  if (role !== 'Admin' && writes && schemaName === 'PrintTemplate') {
    return false;
  }
  if (role === 'Data Entry' && writes && schemaName) {
    return dataEntryVouchers.has(schemaName);
  }
  return true;
}

/** Mirrors checkRead in backend/database/users.ts. */
export function canSee(schemaName: string): boolean {
  if (!session.hasUsers || !isPayrollDoctype(schemaName)) {
    return true;
  }
  return can('create', schemaName);
}

/** Mirrors checkCustomWrite in backend/database/users.ts. */
function canCustom(
  role: CustomRole,
  action: SessionAction,
  schemaName?: string
): boolean {
  switch (action) {
    case 'create':
    case 'edit':
    case 'delete':
      return schemaName
        ? role.doctypes.flatMap(getImpliedDoctypes).includes(schemaName)
        : role.doctypes.length > 0;
    case 'setup':
      return role.doctypes.length > 0;
    case 'submit':
    case 'cancel':
      return role.canSubmit;
    case 'reports':
      return role.reports;
    default:
      return false;
  }
}

/** The backend's own message, without IPC or error-class prefixes. */
export function backendMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:\w*Error:?\s+)+/, '')
    .trim();
}
