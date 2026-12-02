import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { ModelNameEnum } from 'models/types';
import { getSchemas } from 'schemas';
import test from 'tape';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';
import DatabaseCore from '../core';
import { DatabaseManager } from '../manager';
import { getLedgerIntegrityIssues } from '../ledgerIntegrity';

test('ledger integrity reports exact imbalances, missing documents and incomplete reversals', async (t) => {
  const db = new DatabaseCore();
  await db.connect();

  try {
    db.setSchemaMap(getSchemas('in', []));
    await db.migrate();
    const knex = db.knex!;
    await knex.raw('PRAGMA foreign_keys=OFF');

    // Vouchers are inserted before their entries; the missing-entries kind is
    // covered by its own test below.
    const issues = async (scale?: number) =>
      (await getLedgerIntegrityIssues(db, scale)).filter(
        (issue) => issue.kind !== 'missing-entries'
      );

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
      await issues(),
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

    const initialIssues = await issues();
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
      await issues(),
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
      (await issues(12)).find((issue) => issue.referenceName === 'balanced')
        ?.kind,
      'unbalanced',
      'checks the selected company scale'
    );
  } finally {
    await db.close();
  }
});

let manager: DatabaseManager;
const fyo = new Fyo({
  DatabaseDemux: class extends DatabaseManager {
    constructor() {
      super();
      manager = this;
    }
  },
  AuthDemux: DummyAuthDemux,
  isTest: true,
  isElectron: false,
});
setupTestFyo(fyo, __filename);

test('ledger integrity reports submitted vouchers that have no ledger entries', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Pen',
      rate: 100,
      unit: 'Unit',
      for: 'Both',
    })
    .sync();
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name: 'John' }).sync();

  const invoice = async (rate: number, submit = true) => {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      account: 'Debtors',
      party: 'John',
      items: [{ item: 'Pen', rate, quantity: 1 }],
    });
    await doc.sync();
    if (submit) {
      await doc.submit();
    }
    return doc.name!;
  };
  const journalEntry = async (amount: number) => {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
      entryType: 'Journal Entry',
      accounts: [
        { account: 'Cash', debit: amount },
        { account: 'Sales', credit: amount },
      ],
    });
    await doc.sync();
    await doc.submit();
    return doc.name!;
  };

  const normal = await invoice(100);
  const stripped = await invoice(100);
  const cancelled = await invoice(100);
  const zeroTotal = await invoice(0);
  const draft = await invoice(100, false);
  const emptyJournal = await journalEntry(0);
  const strippedJournal = await journalEntry(5);

  const db = manager.db!;
  const knex = db.knex!;
  const ledgerRows = (referenceName: string) =>
    knex('AccountingLedgerEntry').where({ referenceName });
  t.ok((await ledgerRows(zeroTotal)).length > 0, 'zero invoice still posts');
  t.equal(
    (await ledgerRows(emptyJournal)).length,
    0,
    'zero journal posts none'
  );

  const cancelledDoc = await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    cancelled
  );
  await cancelledDoc.cancel();
  await knex.raw('PRAGMA foreign_keys=OFF');
  await knex('AccountingLedgerEntry')
    .whereIn('referenceName', [stripped, cancelled, strippedJournal])
    .delete();

  const missing = (await getLedgerIntegrityIssues(db)).filter(
    (issue) => issue.kind === 'missing-entries'
  );
  t.deepEqual(
    missing,
    [
      {
        kind: 'missing-entries',
        referenceType: 'JournalEntry',
        referenceName: strippedJournal,
        entryName: null,
      },
      {
        kind: 'missing-entries',
        referenceType: 'SalesInvoice',
        referenceName: stripped,
        entryName: null,
      },
    ],
    'reports only the submitted voucher whose entries were deleted'
  );
  const reported = missing.map((issue) => issue.referenceName);
  for (const [name, why] of [
    [normal, 'normal submitted invoice'],
    [cancelled, 'cancelled invoice'],
    [draft, 'draft invoice'],
    [zeroTotal, 'zero-total invoice'],
    [emptyJournal, 'all-zero journal entry'],
  ]) {
    t.notOk(reported.includes(name), `${why} is not reported`);
  }
});

closeTestFyo(fyo, __filename);
