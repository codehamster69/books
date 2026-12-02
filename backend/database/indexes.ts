/**
 * Secondary indexes for tables that grow with the number of vouchers.
 *
 * Without these, every report, dashboard query and document load scans
 * whole tables: at 500k vouchers a single invoice open spends ~60 ms
 * scanning its item table and the Trial Balance spends ~9 s sorting the
 * ledger.
 *
 * Indexes are (re)created idempotently after every migration, see
 * `DatabaseCore.ensureIndexes`, because SQLite table rebuilds
 * (`prestigeTheTable`) drop them. Every child table additionally gets an
 * index on `parent`.
 *
 * An index whose columns are missing from the table is skipped, so this
 * list may name fields that a schema does not (yet) have.
 */
export const tableIndexes: Record<string, string[][]> = {
  AccountingLedgerEntry: [
    ['account', 'date'],
    ['date', 'created'],
    ['referenceType', 'referenceName'],
    ['party'],
  ],
  StockLedgerEntry: [
    ['item', 'location', 'date'],
    ['date', 'created'],
    ['referenceType', 'referenceName'],
  ],
  PaymentFor: [['referenceType', 'referenceName']],
  SalesInvoice: [['party'], ['date']],
  PurchaseInvoice: [['party'], ['date']],
  Payment: [['party'], ['date']],
  JournalEntry: [['date']],
  Shipment: [['party'], ['date']],
  PurchaseReceipt: [['party'], ['date']],
};

export function getIndexName(tableName: string, columns: string[]) {
  return `idx_${tableName}_${columns.join('_')}`;
}
