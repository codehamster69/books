import test from 'tape';
import { createHash } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import AuditLog from '../../../schemas/core/AuditLog.json';
import { Schema, SchemaMap } from '../../../schemas/types';
import { getSchemas } from '../../../schemas';
import DatabaseCore from '../core';
import { DatabaseManager } from '../manager';
import { verifyAuditLog } from '../auditLog';
import { getDefaultMetaFieldValueMap } from '../../helpers';
import { assertThrows, getBuiltTestSchemaMap } from './helpers';

const schemaMap: SchemaMap = getBuiltTestSchemaMap();
schemaMap.AuditLog = AuditLog as Schema;

async function getDb(map: SchemaMap = schemaMap) {
  const db = new DatabaseCore();
  await db.connect();
  db.setSchemaMap(map);
  await db.migrate();
  return db;
}

async function entries(db: DatabaseCore) {
  return (await db.knex!('AuditLog').orderBy('seq')) as Record<string, any>[];
}

function assertString(
  value: unknown,
  message: string
): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error(message);
  }
}

test('AuditLog schema is internal and has only the ledger columns', async (t) => {
  const builtSchema = getSchemas('-', []).AuditLog!;
  t.equal(builtSchema.create, false, 'schema is hidden from creation');
  t.deepEqual(
    builtSchema.fields.map(({ fieldname }) => fieldname),
    [
      'name',
      'seq',
      'timestamp',
      'user',
      'schemaName',
      'docName',
      'action',
      'before',
      'after',
      'prevHash',
      'hash',
    ],
    'schema has exactly the audit columns'
  );
  t.equal(
    builtSchema.fields.length,
    11,
    'schema receives no injected metadata or custom fields'
  );
  t.ok(
    builtSchema.fields.every(({ readOnly }) => readOnly),
    'all audit fields are read-only'
  );
  t.end();
});

test('audit log records insert, update, rename, and delete snapshots', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('Customer', {
    ...meta,
    name: 'A-1',
    email: 'old@example.test',
  });
  await db.update('Customer', { name: 'A-1', email: 'new@example.test' });
  await db.rename('Customer', 'A-1', 'A-2');
  await db.delete('Customer', 'A-2');

  const rows = (await entries(db)).filter(
    ({ schemaName, docName }) =>
      (schemaName === 'Customer' && docName === 'A-1') ||
      (schemaName === 'Customer' && docName === 'A-2')
  );
  t.deepEqual(
    rows.map(({ action }) => action),
    ['insert', 'update', 'rename', 'delete'],
    'all CRUD operations are recorded in order'
  );
  t.equal(
    JSON.parse(rows[0].after).email,
    'old@example.test',
    'insert captures after snapshot'
  );
  t.equal(
    JSON.parse(rows[1].before).email,
    'old@example.test',
    'update captures before snapshot'
  );
  t.equal(
    JSON.parse(rows[1].after).email,
    'new@example.test',
    'update captures after snapshot'
  );
  t.equal(
    rows[2].docName,
    'A-2',
    'rename is recorded under the resulting document name'
  );
  t.equal(
    JSON.parse(rows[3].before).name,
    'A-2',
    'delete captures final document snapshot'
  );
  t.end();
  await db.close();
});

test('audit log records submit and cancel transitions and child snapshots', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('Customer', { ...meta, name: 'Buyer' });
  await db.insert('SalesInvoice', {
    ...meta,
    name: 'INV-1',
    customer: 'Buyer',
    account: 'Debtors',
    submitted: false,
    cancelled: false,
  });
  await db.update('SalesInvoice', {
    name: 'INV-1',
    items: [{ item: 'Widget', quantity: 1, rate: 10, amount: 10 }],
  });
  await db.update('SalesInvoice', { name: 'INV-1', submitted: true });
  await db.update('SalesInvoice', { name: 'INV-1', cancelled: true });

  const rows = await entries(db);
  const invoiceRows = rows.filter(
    ({ schemaName }) => schemaName === 'SalesInvoice'
  );
  const childRows = rows.filter(
    ({ schemaName }) => schemaName === 'SalesInvoiceItem'
  );
  t.deepEqual(
    invoiceRows.map(({ action }) => action),
    ['insert', 'update', 'submit', 'cancel'],
    'invoice actions are recorded in exact order'
  );
  t.equal(
    childRows.length,
    0,
    'nested child changes are included through the parent only'
  );
  t.equal(
    JSON.parse(invoiceRows[1].after).items[0].item,
    'Widget',
    'parent snapshot includes child state'
  );
  t.end();
  await db.close();
});

test('renamed masters update drafts and cannot change posted invoices', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('Customer', { ...meta, name: 'Rename buyer' });
  await db.insert('SalesInvoice', {
    ...meta,
    name: 'Draft invoice',
    customer: 'Rename buyer',
    account: 'Debtors',
    submitted: false,
    cancelled: false,
  });
  await db.rename('Customer', 'Rename buyer', 'Renamed buyer');
  const draft = (await entries(db)).find(
    ({ schemaName, docName, action }) =>
      schemaName === 'SalesInvoice' &&
      docName === 'Draft invoice' &&
      action === 'update'
  );
  assertString(draft?.before, 'draft update audit row has a before snapshot');
  assertString(draft?.after, 'draft update audit row has an after snapshot');
  t.equal(
    JSON.parse(draft.before).customer,
    'Rename buyer',
    'draft audit captures prior master link'
  );
  t.equal(
    JSON.parse(draft.after).customer,
    'Renamed buyer',
    'draft audit captures updated master link'
  );

  await db.insert('SalesInvoice', {
    ...meta,
    name: 'Posted invoice',
    customer: 'Renamed buyer',
    account: 'Debtors',
    submitted: true,
    cancelled: false,
  });
  const countBefore = (await entries(db)).length;
  await assertThrows(
    () => db.rename('Customer', 'Renamed buyer', 'Blocked buyer'),
    'renaming a master referenced by a posted invoice is blocked'
  );
  t.equal(
    (await entries(db)).length,
    countBefore,
    'blocked master rename appends no audit row'
  );
  t.equal(
    await db.exists('Customer', 'Renamed buyer'),
    true,
    'blocked master remains unchanged'
  );
  await db.close();
  t.end();
});

test('audit log records direct child CRUD and single value settings snapshots', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('Customer', { ...meta, name: 'Child parent' });
  await db.insert('SalesInvoice', {
    ...meta,
    name: 'Child invoice',
    customer: 'Child parent',
    account: 'Debtors',
    submitted: false,
    cancelled: false,
  });
  await db.insert('SalesInvoice', {
    ...meta,
    name: 'Other child invoice',
    customer: 'Child parent',
    account: 'Debtors',
    submitted: false,
    cancelled: false,
  });
  await db.insert('SalesInvoiceItem', {
    ...meta,
    name: 'direct-child',
    item: 'Widget',
    quantity: 1,
    rate: 10,
    amount: 10,
    idx: 1,
    parent: 'Child invoice',
    parentFieldname: 'items',
    parentSchemaName: 'SalesInvoice',
  });
  await db.update('SalesInvoiceItem', { name: 'direct-child', quantity: 2 });
  const actionsBeforeReuse = (await entries(db)).filter(
    ({ schemaName, docName }) =>
      schemaName === 'SalesInvoice' && docName === 'Child invoice'
  ).length;
  await assertThrows(
    () =>
      db.update('SalesInvoiceItem', {
        name: 'direct-child',
        parent: 'Other child invoice',
      }),
    'a child cannot be reused under another parent'
  );
  t.equal(
    (await entries(db)).filter(
      ({ schemaName, docName }) =>
        schemaName === 'SalesInvoice' && docName === 'Child invoice'
    ).length,
    actionsBeforeReuse,
    'rejected child reuse appends no parent audit row'
  );
  await db.delete('SalesInvoiceItem', 'direct-child');

  await db.insert('SystemSettings', { locale: 'fr-FR' });
  await db.update('SystemSettings', { locale: 'de-DE' });
  await db.delete('SystemSettings', 'locale');

  const rows = await entries(db);
  const childRows = rows.filter(
    ({ schemaName }) => schemaName === 'SalesInvoiceItem'
  );
  const ownerRows = rows.filter(
    ({ schemaName, docName }) =>
      schemaName === 'SalesInvoice' && docName === 'Child invoice'
  );
  const settingsRows = (await entries(db))
    .filter(({ schemaName }) => schemaName === 'SystemSettings')
    .slice(-3);
  t.equal(
    childRows.length,
    0,
    'child mutations are attributed to their owning invoice schema'
  );
  t.deepEqual(
    ownerRows.map(({ action }) => action),
    ['insert', 'update', 'update', 'update'],
    'direct child insert, update, and delete each log one parent update'
  );
  t.deepEqual(
    settingsRows.map(({ action }) => action),
    ['insert', 'update', 'delete'],
    'single value insert, update, and delete are audited'
  );
  t.equal(
    JSON.parse(settingsRows[1].before).locale,
    'fr-FR',
    'single update has before snapshot'
  );
  t.equal(
    JSON.parse(settingsRows[2].before).locale,
    'de-DE',
    'single delete has before snapshot'
  );
  await db.close();
  t.end();
});

test('audit log covers bulk delete, enforces immutability, and rolls back both write directions', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('Customer', { ...meta, name: 'Bulk-1' });
  await db.insert('Customer', { ...meta, name: 'Bulk-2' });
  await db.deleteAll('Customer', { name: ['in', ['Bulk-1', 'Bulk-2']] });
  const deleted = (await entries(db)).filter(
    ({ action }) => action === 'delete'
  );
  t.equal(deleted.length, 2, 'bulk delete logs each deleted document');

  await db.insert('Customer', { ...meta, name: 'Bulk-3' });
  await db.insert('Customer', { ...meta, name: 'Bulk-4' });
  const auditCountBeforeFailure = (await entries(db)).length;
  await db.knex!.raw(
    "CREATE TRIGGER fail_second_bulk_audit BEFORE INSERT ON AuditLog WHEN NEW.docName = 'Bulk-4' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END"
  );
  await assertThrows(
    () => db.deleteAll('Customer', { name: ['in', ['Bulk-3', 'Bulk-4']] }),
    'a failed later audit write rejects the whole bulk delete'
  );
  t.equal(
    await db.exists('Customer', 'Bulk-3'),
    true,
    'bulk rollback restores the first deleted source row'
  );
  t.equal(
    await db.exists('Customer', 'Bulk-4'),
    true,
    'bulk rollback preserves the failing source row'
  );
  t.equal(
    (await entries(db)).length,
    auditCountBeforeFailure,
    'bulk rollback removes the earlier audit row'
  );
  await db.knex!.raw('DROP TRIGGER fail_second_bulk_audit');

  await assertThrows(
    () => db.update('AuditLog', { name: '1', action: 'tampered' }),
    'direct ORM updates to the audit log are blocked'
  );
  await assertThrows(
    () => db.delete('AuditLog', '1'),
    'direct ORM deletes from the audit log are blocked'
  );
  await assertThrows(
    () => db.deleteAll('AuditLog', {}),
    'bulk deletes from the audit log are blocked'
  );
  await db.insert('Customer', { ...meta, name: 'Posted buyer' });
  await db.insert('SalesInvoice', {
    ...meta,
    name: 'INV-POSTED',
    customer: 'Posted buyer',
    account: 'Debtors',
    submitted: true,
    cancelled: false,
    items: [{ item: 'Widget', quantity: 1, rate: 10, amount: 10 }],
  });
  await assertThrows(
    () => db.update('SalesInvoice', { name: 'INV-POSTED', account: 'Changed' }),
    'posted document cannot be modified'
  );
  await assertThrows(
    () =>
      db.update('SalesInvoice', {
        name: 'INV-POSTED',
        cancelled: true,
        account: 'Changed',
      }),
    'cancellation cannot be mixed with edits to a posted document'
  );
  const [postedItem] = await db.getAll('SalesInvoiceItem', {
    filters: { parent: 'INV-POSTED' },
  });
  assertString(
    postedItem?.name,
    'posted invoice has a child item with a string name'
  );
  await assertThrows(
    () =>
      db.update('SalesInvoiceItem', {
        name: postedItem.name,
        quantity: 2,
      }),
    'posted child document cannot be modified directly'
  );

  await db.knex!.raw(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON AuditLog BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END"
  );
  await assertThrows(
    () => db.insert('Customer', { ...meta, name: 'Must roll back' }),
    'a failed audit write rejects its source mutation'
  );
  t.equal(
    await db.exists('Customer', 'Must roll back'),
    false,
    'source insert rolls back'
  );
  await db.knex!.raw('DROP TRIGGER fail_audit');
  await db.insert('Customer', { ...meta, name: 'Rollback update' });
  await db.knex!.raw(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON AuditLog BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END"
  );
  await assertThrows(
    () =>
      db.update('Customer', {
        name: 'Rollback update',
        email: 'must-not-stick',
      }),
    'a failed audit write rejects its source update'
  );
  t.equal(
    (await db.get('Customer', 'Rollback update')).email,
    null,
    'source update rolls back when audit insert fails'
  );
  await db.knex!.raw('DROP TRIGGER fail_audit');
  await db.knex!.raw(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON AuditLog BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END"
  );
  await assertThrows(
    () => db.delete('Customer', 'Rollback update'),
    'a failed audit write rejects its source delete'
  );
  t.equal(
    await db.exists('Customer', 'Rollback update'),
    true,
    'source delete rolls back when audit insert fails'
  );
  await db.close();
  t.end();
});

test('audit chain has a genesis row, detects raw SQL tampering, and verifies from seq one', async (t) => {
  const db = await getDb();
  const rows = await entries(db);
  t.equal(rows[0].seq, 1, 'genesis is the first sequence');
  t.equal(rows[0].docName, 'audit started', 'genesis uses the documented name');
  await assertThrows(
    () => db.knex!('AuditLog').insert({ ...rows[0], name: 'duplicate-seq' }),
    'sequence number is unique'
  );
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: true, brokenSeq: null },
    'fresh chain verifies'
  );

  await db.insert('Customer', {
    ...getDefaultMetaFieldValueMap(),
    name: 'Tamper target',
  });
  await db.knex!.raw("UPDATE AuditLog SET action = 'tampered' WHERE seq = 2");
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: false, brokenSeq: 2 },
    'verifier reports raw SQL edits at the first non-genesis sequence'
  );

  const { hash, ...payload } = rows[0];
  const canonical = (value: unknown): string => {
    if (value === null || typeof value !== 'object')
      return JSON.stringify(value) ?? 'undefined';
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical(
            (value as Record<string, unknown>)[key]
          )}`
      )
      .join(',')}}`;
  };
  t.equal(
    createHash('sha256')
      .update(payload.prevHash + canonical(payload))
      .digest('hex'),
    hash,
    'hash is sha256 of prevHash followed by the canonical complete payload'
  );
  const { prevHash: _prevHash, ...payloadWithoutPrevHash } = payload;
  t.notEqual(
    createHash('sha256')
      .update(canonical(payloadWithoutPrevHash))
      .digest('hex'),
    hash,
    'hash commits to the preceding hash'
  );

  await db.knex!.raw("UPDATE AuditLog SET action = 'tampered' WHERE seq = 1");
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: false, brokenSeq: 1 },
    'verifier reports the first altered sequence'
  );
  await db.migrate();
  t.equal(
    (await entries(db)).filter(({ docName }) => docName === 'audit started')
      .length,
    1,
    'migration does not add a second genesis row'
  );
  await db.close();
  t.end();
});

test('a company with a damaged log can reopen for inspection', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-audit-open-'));
  const file = path.join(dir, 'company.db');
  const manager = new DatabaseManager();
  try {
    await manager.connectToDatabase(file, 'in');
    await manager.db!.delete('SystemSettings', 'dateFormat');
    await manager.db!.knex!.raw('alter table AuditLog drop column "after"');
    await manager.call('close');

    await manager.connectToDatabase(file);
    t.deepEqual(await manager.callBespoke('verifyAuditLog'), {
      ok: false,
      brokenSeq: 1,
    });
    await assertThrows(
      () => manager.db!.update('SystemSettings', { dateFormat: 'yyyy-MM-dd' }),
      'writes that cannot be recorded fail'
    );
    t.deepEqual(
      await manager.db!.getSingleValues({
        parent: 'SystemSettings',
        fieldname: 'dateFormat',
      }),
      [],
      'neither startup maintenance nor a failed save changed the setting'
    );
  } finally {
    await manager.call('close');
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('audit verifier detects edited and deleted middle entries', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  for (const name of ['Middle-1', 'Middle-2', 'Middle-3']) {
    await db.insert('Customer', { ...meta, name });
  }
  await db.knex!('AuditLog').where({ seq: 3 }).update({ action: 'tampered' });
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: false, brokenSeq: 3 },
    'verifier reports an edited middle entry'
  );
  await db.knex!('AuditLog').where({ seq: 3 }).delete();
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: false, brokenSeq: 3 },
    'verifier reports a deleted middle entry'
  );
  await db.close();
  t.end();
});

test('audit verifier keeps reporting a deleted suffix after later appends', async (t) => {
  const db = await getDb();
  const meta = getDefaultMetaFieldValueMap();
  for (const name of ['Suffix-1', 'Suffix-2', 'Suffix-3']) {
    await db.insert('Customer', { ...meta, name });
  }
  const last = await db.knex!('AuditLog').max('seq as seq').first();
  const deletedSeq = Number(last?.seq);
  await db.knex!('AuditLog').where({ seq: deletedSeq }).delete();
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: false, brokenSeq: deletedSeq },
    'verifier reports the deleted suffix sequence'
  );

  await db.insert('Customer', { ...meta, name: 'Suffix-after-delete' });
  t.deepEqual(
    await verifyAuditLog(db.knex!),
    { ok: false, brokenSeq: deletedSeq },
    'append after suffix deletion preserves the detectable gap'
  );
  await db.close();
  t.end();
});

test('real queue schemas are excluded from audit logging', async (t) => {
  const map = getBuiltTestSchemaMap();
  const realSchemas = getSchemas('-', []);
  map.AuditLog = AuditLog as Schema;
  map.ERPNextSyncQueue = realSchemas.ERPNextSyncQueue!;
  map.FetchFromERPNextQueue = realSchemas.FetchFromERPNextQueue!;
  const db = await getDb(map);
  const before = (await entries(db)).length;
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('ERPNextSyncQueue', {
    ...meta,
    name: 'sync-queue-entry',
    referenceType: 'SalesInvoice',
    documentName: 'INV-QUEUE',
  });
  await db.update('ERPNextSyncQueue', {
    name: 'sync-queue-entry',
    documentName: 'INV-QUEUE-2',
  });
  await db.delete('ERPNextSyncQueue', 'sync-queue-entry');
  await db.insert('FetchFromERPNextQueue', {
    ...meta,
    name: 'fetch-queue-entry',
    referenceType: 'SalesInvoice',
    documentName: 'INV-FETCH',
  });
  t.equal(
    (await entries(db)).length,
    before,
    'queue inserts, updates, and deletes do not append audit rows'
  );
  t.equal(
    await db.exists('FetchFromERPNextQueue', 'fetch-queue-entry'),
    true,
    'real fetch queue schema is writable'
  );
  await db.close();
  t.end();
});

test('genesis records an existing legacy trial balance', async (t) => {
  const db = new DatabaseCore();
  await db.connect();
  const legacySchema: Schema = {
    name: 'AccountingLedgerEntry',
    label: 'Accounting Ledger Entry',
    fields: [
      { fieldname: 'name', fieldtype: 'Data', label: 'Name', required: true },
      {
        fieldname: 'account',
        fieldtype: 'Data',
        label: 'Account',
        required: true,
      },
      { fieldname: 'debit', fieldtype: 'Currency', label: 'Debit' },
      { fieldname: 'credit', fieldtype: 'Currency', label: 'Credit' },
      {
        fieldname: 'reverts',
        fieldtype: 'Link',
        target: 'AccountingLedgerEntry',
        label: 'Reverts',
      },
      {
        fieldname: 'reverted',
        fieldtype: 'Check',
        label: 'Reverted',
        default: false,
      },
    ],
  };
  const legacyMap = { ...schemaMap, AccountingLedgerEntry: legacySchema };
  db.setSchemaMap(legacyMap);
  await db.knex!.schema.createTable('AccountingLedgerEntry', (table) => {
    table.string('name').primary();
    table.string('account').notNullable();
    table.specificType('debit', 'numeric');
    table.string('credit');
    table.boolean('reverted').notNullable().defaultTo(false);
  });
  await db.knex!('AccountingLedgerEntry').insert([
    {
      name: 'legacy-1',
      account: 'Cash',
      debit: '12.50',
      credit: '0.00',
      reverted: false,
    },
    {
      name: 'legacy-2',
      account: 'Cash',
      debit: '9007199254740993',
      credit: '2.25',
      reverted: false,
    },
    {
      name: 'legacy-3',
      account: 'Cash',
      debit: '900.00',
      credit: '0.00',
      reverted: true,
    },
  ]);
  await db.migrate();
  const genesis = (await entries(db))[0];
  t.deepEqual(
    JSON.parse(genesis.after).trialBalance,
    [
      {
        account: 'Cash',
        debit: '9007199254741005.50000000000',
        credit: '2.25000000000',
      },
    ],
    'genesis preserves exact non-reverted totals across the foreign key migration'
  );
  await db.close();
  t.end();
});

test('migration creates genesis before applying schema defaults', async (t) => {
  const db = await getDb();
  const genesis = (await entries(db))[0];
  const after = JSON.parse(genesis.after);
  t.deepEqual(
    after,
    {
      trialBalance: [],
      trialBalanceHash: createHash('sha256').update('[]').digest('hex'),
    },
    'empty ledger is anchored before other migration defaults are inserted'
  );
  t.equal(
    (
      await db.getSingleValues({
        fieldname: 'locale',
        parent: 'SystemSettings',
      })
    )[0].value,
    'en-IN',
    'single-value defaults are still initialized after genesis'
  );
  await db.close();
  t.end();
});

test('operational voucher state is effective in reads and filters but kept outside source rows', async (t) => {
  const stateMap = getBuiltTestSchemaMap();
  stateMap.AuditLog = AuditLog as Schema;
  stateMap.SalesInvoice!.fields.push(
    {
      fieldname: 'outstandingAmount',
      fieldtype: 'Currency',
      label: 'Outstanding Amount',
    },
    {
      fieldname: 'stockNotTransferred',
      fieldtype: 'Float',
      label: 'Stock Not Transferred',
    }
  );
  stateMap.SalesInvoiceItem!.fields.push({
    fieldname: 'stockNotTransferred',
    fieldtype: 'Float',
    label: 'Stock Not Transferred',
  });
  const db = await getDb(stateMap);
  const meta = getDefaultMetaFieldValueMap();
  await db.insert('Customer', { ...meta, name: 'State buyer' });
  await db.insert('SalesInvoice', {
    ...meta,
    name: 'State invoice',
    customer: 'State buyer',
    account: 'Debtors',
    submitted: true,
    cancelled: false,
    items: [{ item: 'Widget', quantity: 2, rate: 10, amount: 20 }],
  });
  const [{ name: itemName }] = await db.getAll('SalesInvoiceItem', {
    fields: ['name'],
    filters: { parent: 'State invoice' },
  });
  assertString(itemName, 'state invoice child has a string name');
  await db.updateVoucherState(
    'SalesInvoice',
    'State invoice',
    {
      outstandingAmount: '12.50',
      stockNotTransferred: 1,
    },
    [{ name: itemName, stockNotTransferred: 1 }]
  );

  const effective = await db.get('SalesInvoice', 'State invoice');
  const raw = await db.knex!('SalesInvoice')
    .where({ name: 'State invoice' })
    .first();
  const filtered = await db.getAll('SalesInvoice', {
    fields: ['name'],
    filters: { outstandingAmount: ['=', '12.50'] },
  });
  const item = await db.get('SalesInvoiceItem', itemName);
  t.equal(
    effective.outstandingAmount,
    '12.50',
    'single reads expose operational amount exactly'
  );
  t.equal(
    raw.outstandingAmount,
    null,
    'operational amount is not written to the voucher row'
  );
  t.deepEqual(
    filtered.map(({ name }) => name),
    ['State invoice'],
    'filters use effective operational values'
  );
  t.equal(
    item.stockNotTransferred,
    1,
    'child reads expose operational stock state'
  );
  const audit = (await entries(db)).filter(
    ({ schemaName, docName }) =>
      schemaName === 'SalesInvoice' && docName === 'State invoice'
  );
  t.deepEqual(
    audit.map(({ action }) => action),
    ['insert', 'update'],
    'operational state changes append one parent audit update'
  );
  t.equal(
    JSON.parse(audit[1].before).outstandingAmount,
    null,
    'audit before snapshot captures the effective old value'
  );
  t.equal(
    JSON.parse(audit[1].after).outstandingAmount,
    '12.50',
    'audit after snapshot preserves the exact effective amount'
  );

  try {
    await db.update('SalesInvoice', {
      name: 'State invoice',
      cancelled: true,
    });
    await assertThrows(
      () =>
        db.updateVoucherState(
          'SalesInvoice',
          'State invoice',
          { stockNotTransferred: 0 },
          [{ name: itemName, stockNotTransferred: 0 }]
        ),
      'cancelled invoices reject projected parent and child stock state changes'
    );
    const cancelled = await db.get('SalesInvoice', 'State invoice');
    const cancelledItem = await db.get('SalesInvoiceItem', itemName);
    t.equal(
      cancelled.stockNotTransferred,
      1,
      'rejected projection leaves cancelled invoice operational state unchanged'
    );
    t.equal(
      cancelledItem.stockNotTransferred,
      1,
      'rejected projection leaves cancelled child operational state unchanged'
    );

    await db.updateVoucherState('SalesInvoice', 'State invoice', {
      outstandingAmount: '7.50',
    });
    t.equal(
      (await db.get('SalesInvoice', 'State invoice')).outstandingAmount,
      '7.50',
      'linked payment cancellation can update outstanding amount on a cancelled invoice'
    );
  } finally {
    await db.close();
  }
  t.end();
});
