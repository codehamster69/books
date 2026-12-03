import assert from 'assert';
import { verifyAuditLog } from 'backend/database/auditLog';
import { DatabaseManager } from 'backend/database/manager';
import { Fyo } from 'fyo';
import { DummyAuthDemux } from 'fyo/tests/helpers';
import { JournalEntry } from 'models/baseModels/JournalEntry/JournalEntry';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, setupTestFyo } from 'tests/helpers';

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
const ledger = ModelNameEnum.AccountingLedgerEntry;

test('posting and reversal roll back every line on a third-line failure', async (t) => {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    accounts: [
      { account: 'Cash', debit: '0.99999999999' },
      { account: 'Debtors', debit: '0.00000000001' },
      { account: 'Sales', credit: '1.00' },
    ],
  }) as JournalEntry;
  await doc.sync();
  const knex = manager.db!.knex!;
  const reference = { referenceType: doc.schemaName, referenceName: doc.name! };
  const rows = () => knex(ledger).where(reference).orderBy('name');

  // This connection-local hook fails only after SQLite has seen two inserts.
  await knex.raw(`create temp trigger fail_third_line before insert on AccountingLedgerEntry
    when (select count(*) from AccountingLedgerEntry
      where referenceType = new.referenceType and referenceName = new.referenceName
      and (reverts is null) = (new.reverts is null)) = 2
    begin select raise(abort, 'injected third-line failure'); end`);
  await assert.rejects(doc.submit(), /injected third-line failure/);
  t.equal((await rows()).length, 0, 'failed post left zero rows');

  await knex.raw('drop trigger fail_third_line');
  const posting = await doc.getPosting();
  await posting.post();
  const originals = await rows();
  t.equal(originals.length, 3, 'balanced retry wrote all three lines');

  await knex.raw(`create temp trigger fail_third_reversal before insert on AccountingLedgerEntry
    when new.reverts is not null and (select count(*) from AccountingLedgerEntry
      where referenceType = new.referenceType and referenceName = new.referenceName
      and reverts is not null) = 2
    begin select raise(abort, 'injected reversal failure'); end`);
  await assert.rejects(doc.cancel(), /injected reversal failure/);
  t.deepEqual(
    await rows(),
    originals,
    'rollback restored original flags and audit fields'
  );
  const cached = await fyo.doc.getDoc(ledger, originals[0].name as string);
  t.equal(cached.reverted, false, 'original is active before the retry');
  await knex.raw('drop trigger fail_third_reversal');
  await posting.postReverse();
  const refreshed = await fyo.doc.getDoc(ledger, cached.name!);
  t.equal(refreshed.reverted, true, 'cached original refreshes after commit');
  const reversed = await rows();
  t.equal(reversed.length, 6, 'retry created one inverse per original');
  for (const original of originals) {
    const inverse = reversed.find((row) => row.reverts === original.name);
    t.ok(
      inverse &&
        inverse.debit === original.credit &&
        inverse.credit === original.debit,
      'inverse swaps stored amounts exactly'
    );
  }
  await posting.postReverse();
  t.deepEqual(await rows(), reversed, 'repeated reversal is idempotent');
});

test('the database rejects a one-unit imbalance in stored voucher rows', async (t) => {
  const knex = manager.db!.knex!;
  const reference = {
    referenceType: 'JournalEntry',
    referenceName: 'exact-check',
  };
  const lines = [
    { account: 'Cash', debit: '999999.99999999999', credit: '0' },
    { account: 'Sales', debit: '0', credit: '999999.99999999998' },
  ];
  const post = () =>
    fyo.db.postLedgerEntries(
      reference.referenceType,
      reference.referenceName,
      lines,
      { reverse: false }
    );

  // Call the backend path directly, bypassing the model's friendly precheck.
  await assert.rejects(post(), /unbalanced/i);
  t.equal(
    await fyo.db.count(ledger, { filters: reference }),
    0,
    'unbalanced batch rolled back'
  );

  lines[1].credit = lines[0].debit;
  await knex.raw(`create temp trigger alter_stored_credit after insert on AccountingLedgerEntry
    when new.account = 'Sales'
    begin update AccountingLedgerEntry set credit = '999999.99999999998' where name = new.name; end`);
  await assert.rejects(post(), /unbalanced/i);
  t.equal(
    await fyo.db.count(ledger, { filters: reference }),
    0,
    'balance check read the rows after SQLite wrote them'
  );
  await knex.raw('drop trigger alter_stored_credit');

  const posted = await post();
  t.equal(posted.length, 2, 'exactly balanced batch was accepted');
  await assert.rejects(post(), /already exist/);
  t.equal(
    await fyo.db.count(ledger, { filters: reference }),
    2,
    'duplicate posting did not double the ledger'
  );
});

test('ledger rows posted and reversed are in the audit trail', async (t) => {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    entryType: 'Journal Entry',
    accounts: [
      { account: 'Cash', debit: '5.00' },
      { account: 'Sales', credit: '5.00' },
    ],
  }) as JournalEntry;
  await doc.sync();
  await doc.submit();
  await doc.cancel();

  const knex = manager.db!.knex!;
  const names = (
    (await knex(ledger)
      .where({ referenceType: doc.schemaName, referenceName: doc.name! })
      .select('name')) as { name: string }[]
  ).map(({ name }) => name);
  const audit = (await knex('AuditLog')
    .where({ schemaName: ledger })
    .whereIn('docName', names)
    .orderBy('seq')
    .select('docName', 'action')) as { docName: string; action: string }[];

  t.equal(names.length, 4, 'two lines and two reversals');
  t.deepEqual(
    names.map((name) => audit.filter((row) => row.docName === name).length > 0),
    [true, true, true, true],
    'every ledger row has an audit entry'
  );
  t.equal(
    audit.filter(({ action }) => action === 'update').length,
    2,
    'marking the originals reverted is recorded'
  );
  t.ok((await verifyAuditLog(knex)).ok, 'the audit chain still verifies');
});

closeTestFyo(fyo, __filename);
