import { getSchemas } from 'schemas';
import test from 'tape';
import DatabaseCore from '../core';
import { getLedgerIntegrityIssues } from '../ledgerIntegrity';

test('ledger integrity reports exact imbalances, missing documents and incomplete reversals', async (t) => {
  const db = new DatabaseCore();
  await db.connect();

  try {
    db.setSchemaMap(getSchemas('in', []));
    await db.migrate();
    const knex = db.knex!;
    await knex.raw('PRAGMA foreign_keys=OFF');

    const date = '2024-01-01';
    const meta = {
      created: date,
      modified: date,
      createdBy: 'Administrator',
      modifiedBy: 'Administrator',
    };
    const references = [
      ['balanced', false],
      ['unbalanced', false],
      ['active-imbalance', false],
      ['stranded-reversal', false],
      ['reversed', true],
      ['incomplete', true],
    ] as const;
    await knex('JournalEntry').insert(
      references.map(([name, cancelled]) => ({
        ...meta,
        name,
        date,
        cancelled,
        submitted: true,
        numberSeries: 'JV-',
        entryType: 'Journal Entry',
      }))
    );
    await knex('Shipment').insert({
      ...meta,
      name: 'unbalanced',
      date,
      cancelled: false,
      submitted: true,
      numberSeries: 'SHPM-',
      party: 'Customer',
    });

    let entryCount = 0;
    const entry = (
      referenceName: string,
      debit: string,
      credit: string,
      reverted = false,
      reverts: string | null = null,
      referenceType = 'JournalEntry'
    ) => ({
      ...meta,
      name: String(++entryCount),
      date,
      account: 'Test Account',
      referenceType,
      referenceName,
      debit,
      credit,
      reverted,
      reverts,
    });

    const reversedDebit = entry('reversed', '0.40', '0', true);
    const reversedCredit = entry('reversed', '0', '0.40', true);
    await knex('AccountingLedgerEntry').insert([
      entry('balanced', '0.10000000000', '0'),
      entry('balanced', '0.20000000000', '0'),
      entry('balanced', '0', '0.30000000000'),
      reversedDebit,
      reversedCredit,
      entry('reversed', '0', '0.4', true, reversedDebit.name),
      entry('reversed', '0.4', '0', true, reversedCredit.name),
    ]);
    t.deepEqual(
      await getLedgerIntegrityIssues(db),
      [],
      'balanced and reversed references are clean'
    );

    await knex('AccountingLedgerEntry').insert([
      entry('active-imbalance', '1', '0'),
      entry('active-imbalance', '0', '1', true),
      entry('stranded-reversal', '1', '0', true),
      entry('unbalanced', '999999999999.23000000001', '0'),
      entry(
        'unbalanced',
        '0',
        '999999999999.23000000001',
        false,
        null,
        'Shipment'
      ),
    ]);

    const initialIssues = await getLedgerIntegrityIssues(db);
    t.deepEqual(
      initialIssues,
      [
        {
          kind: 'unbalanced',
          referenceType: 'JournalEntry',
          referenceName: 'active-imbalance',
          entryName: null,
        },
        {
          kind: 'unbalanced',
          referenceType: 'JournalEntry',
          referenceName: 'stranded-reversal',
          entryName: null,
        },
        {
          kind: 'unbalanced',
          referenceType: 'JournalEntry',
          referenceName: 'unbalanced',
          entryName: null,
        },
        {
          kind: 'unbalanced',
          referenceType: 'Shipment',
          referenceName: 'unbalanced',
          entryName: null,
        },
      ],
      'checks active and full balances independently for each reference type and name'
    );

    const markedReverted = entry('incomplete', '7.25', '0', true);
    const stillActive = entry('incomplete', '0', '7.25');
    const missingDocument = entry('deleted', '1', '0');
    const missingSchema = entry(
      'unknown',
      '0',
      '1',
      false,
      null,
      'UnknownSchema'
    );
    const missingReference = {
      ...entry('', '0', '1'),
      referenceName: null,
      referenceType: null,
    };
    await knex('AccountingLedgerEntry').insert([
      entry('unbalanced', '0', '999999999999.23000000000'),
      entry('active-imbalance', '0', '1'),
      entry('stranded-reversal', '0', '1', true),
      entry('active-imbalance', '1', '0', true),
      entry(
        'unbalanced',
        '999999999999.23000000001',
        '0',
        false,
        null,
        'Shipment'
      ),
      missingDocument,
      missingSchema,
      missingReference,
      markedReverted,
      stillActive,
    ]);

    t.deepEqual(
      await getLedgerIntegrityIssues(db),
      [
        {
          kind: 'missing-reference',
          referenceType: null,
          referenceName: null,
          entryName: missingReference.name,
        },
        {
          kind: 'missing-reference',
          referenceType: 'JournalEntry',
          referenceName: 'deleted',
          entryName: missingDocument.name,
        },
        {
          kind: 'unreversed-cancellation',
          referenceType: 'JournalEntry',
          referenceName: 'incomplete',
          entryName: markedReverted.name,
        },
        {
          kind: 'unreversed-cancellation',
          referenceType: 'JournalEntry',
          referenceName: 'incomplete',
          entryName: stillActive.name,
        },
        {
          kind: 'unbalanced',
          referenceType: 'JournalEntry',
          referenceName: 'unbalanced',
          entryName: null,
        },
        {
          kind: 'missing-reference',
          referenceType: 'UnknownSchema',
          referenceName: 'unknown',
          entryName: missingSchema.name,
        },
      ],
      'returns the relevant references and entries without rounding away a one-unit difference'
    );

    await knex('AccountingLedgerEntry').insert(
      entry('balanced', '0.000000000001', '0')
    );
    t.equal(
      (await getLedgerIntegrityIssues(db, 12)).find(
        (issue) => issue.referenceName === 'balanced'
      )?.kind,
      'unbalanced',
      'checks the selected company scale'
    );
  } finally {
    await db.close();
  }
});
