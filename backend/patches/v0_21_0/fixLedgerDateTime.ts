import { DatabaseManager } from '../../database/manager';

async function execute(dm: DatabaseManager) {
  const knex = dm.db!.knex!;
  const sourceTables = [
    'PurchaseInvoice',
    'SalesInvoice',
    'JournalEntry',
    'Payment',
    'StockMovement',
    'StockTransfer',
  ];
  await knex.transaction(async (trx) => {
    const ledger = 'AccountingLedgerEntry';
    if (!(await trx.schema.hasColumn(ledger, 'referenceName'))) {
      return;
    }
    const hasReferenceType = await trx.schema.hasColumn(ledger, 'referenceType');

    for (const table of sourceTables) {
      if (!(await trx.schema.hasColumn(table, 'date'))) {
        continue;
      }

      // Select by type as well as name when older rows recorded it. Different
      // voucher tables can have a document with the same name.
      const sourceDate = trx(table)
        .select(trx.raw("strftime('%Y-%m-%dT%H:%M:%fZ', ??)", [`${table}.date`]))
        .whereRaw('?? = ??', [`${table}.name`, `${ledger}.referenceName`]);
      const { sql, bindings } = sourceDate.toSQL();
      const updates = trx(ledger).whereRaw(`(${sql}) is not null`, bindings);
      if (hasReferenceType) {
        void updates.where((query) => {
          void query.where('referenceType', table).orWhereNull('referenceType');
        });
      }
      await updates.update({ date: sourceDate });
    }
  });
}

export default { execute, beforeMigrate: true };
