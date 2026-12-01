import { t } from 'fyo';
import { ModelNameEnum } from 'models/types';

export const formShortcuts = {
  enter: {
    code: 'Enter',
    displayKeys: ['enter'],
    label: () => t`Move to the next field, adding a table row if needed`,
  },
  previous: {
    displayKeys: ['shift', 'enter'],
    label: () => t`Move to the previous field`,
  },
  escape: {
    code: 'Escape',
    displayKeys: ['esc'],
    label: () => t`Close the dropdown, leave the form, or go back a screen`,
  },
  createLink: {
    code: 'KeyC',
    displayKeys: ['alt', 'C'],
    label: () => t`Create a record from a Link field that offers Create`,
  },
};

/**
 * Tally-style voucher keys. One list drives the key bindings (Sidebar.vue),
 * the shortcuts help screen and the tests, so they cannot drift apart.
 *
 * Credit and debit notes open as journal entries: a return invoice in Ledra
 * needs the invoice it returns, so it is created from that invoice instead.
 */
export interface VoucherShortcut {
  id: string;
  /** KeyboardEvent.code, e.g. 'F4' */
  code: string;
  ctrl: boolean;
  schemaName: ModelNameEnum;
  initData: Record<string, string>;
  label: () => string;
}

export const voucherShortcuts: readonly VoucherShortcut[] = [
  {
    id: 'contra',
    code: 'F4',
    ctrl: false,
    schemaName: ModelNameEnum.JournalEntry,
    initData: { entryType: 'Contra Entry' },
    label: () => t`Contra (cash and bank transfer)`,
  },
  {
    id: 'payment',
    code: 'F5',
    ctrl: false,
    schemaName: ModelNameEnum.Payment,
    initData: { paymentType: 'Pay' },
    label: () => t`Payment`,
  },
  {
    id: 'receipt',
    code: 'F6',
    ctrl: false,
    schemaName: ModelNameEnum.Payment,
    initData: { paymentType: 'Receive' },
    label: () => t`Receipt`,
  },
  {
    id: 'journal',
    code: 'F7',
    ctrl: false,
    schemaName: ModelNameEnum.JournalEntry,
    initData: { entryType: 'Journal Entry' },
    label: () => t`Journal`,
  },
  {
    id: 'sales',
    code: 'F8',
    ctrl: false,
    schemaName: ModelNameEnum.SalesInvoice,
    initData: {},
    label: () => t`Sales`,
  },
  {
    id: 'purchase',
    code: 'F9',
    ctrl: false,
    schemaName: ModelNameEnum.PurchaseInvoice,
    initData: {},
    label: () => t`Purchase`,
  },
  {
    id: 'creditNote',
    code: 'F8',
    ctrl: true,
    schemaName: ModelNameEnum.JournalEntry,
    initData: { entryType: 'Credit Note' },
    label: () => t`Credit Note`,
  },
  {
    id: 'debitNote',
    code: 'F9',
    ctrl: true,
    schemaName: ModelNameEnum.JournalEntry,
    initData: { entryType: 'Debit Note' },
    label: () => t`Debit Note`,
  },
];

/** Keys as the shortcuts help screen shows them, e.g. ['ctrl', 'F8']. */
export function getDisplayKeys(shortcut: VoucherShortcut): string[] {
  return shortcut.ctrl ? ['ctrl', shortcut.code] : [shortcut.code];
}

/** Function keys reach global shortcuts even while a text field has focus. */
export function isFunctionKey(code: string): boolean {
  return /^F([1-9]|1[0-2])$/.test(code);
}
