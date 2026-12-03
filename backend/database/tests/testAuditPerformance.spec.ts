import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { getSchemas } from 'schemas';
import test from 'tape';
import { getDefaultMetaFieldValueMap } from '../../helpers';
import DatabaseCore from '../core';
import { FieldValueMap } from '../types';
import { verifyAuditLog } from '../auditLog';

test('10,000 individual ledger inserts in a file-backed company', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ledra-audit-bench-'));
  const rows = 10_000;
  const schema = getSchemas('in', []);
  async function measure(logged: boolean) {
    const db = new DatabaseCore(
      path.join(dir, logged ? 'logged.db' : 'baseline.db')
    );
    await db.connect();
    try {
      db.setSchemaMap(schema);
      await db.migrate();
      const meta = getDefaultMetaFieldValueMap();
      await db.insert('Account', {
        ...meta,
        name: 'Cash',
        rootType: 'Asset',
        isGroup: 0,
        lft: 1,
        rgt: 2,
      });
      const table = 'AccountingLedgerEntry';
      const tableSchema = schema[table];
      if (!tableSchema) {
        throw new Error(`Missing ${table} schema`);
      }
      const fields = tableSchema.fields;
      const start = performance.now();
      for (let i = 0; i < rows; i++) {
        const entry: FieldValueMap = {
          ...meta,
          name: String(i),
          account: 'Cash',
          debit: '1.00000000000',
          credit: '0.00000000000',
          reverted: 0,
        };
        if (logged) {
          await db.insert(table, entry);
        } else {
          // The pre-audit flat insert issued exactly one autocommitted Knex
          // INSERT, binding all persisted fields. No runtime logging switch.
          const values = Object.fromEntries(
            fields.map(({ fieldname }) => [fieldname, entry[fieldname]])
          );
          await db.knex!(table).insert(values);
        }
      }
      const elapsed = performance.now() - start;
      if (logged) {
        const [{ count }] = await db.knex!('AuditLog')
          .where({ schemaName: table })
          .count('* as count');
        t.equal(count, rows, 'one audit entry per ledger entry');
        t.ok((await verifyAuditLog(db.knex!)).ok, 'complete chain verifies');
      }
      return elapsed;
    } finally {
      await db.close();
    }
  }
  try {
    const baseline = await measure(false);
    const logged = await measure(true);
    t.comment(
      `10k ledger inserts: baseline ${baseline.toFixed(
        0
      )} ms, audited ${logged.toFixed(0)} ms (${(logged / baseline).toFixed(
        2
      )}x)`
    );
    t.ok(
      logged <= 2 * baseline,
      'audited inserts take at most twice the baseline time'
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
