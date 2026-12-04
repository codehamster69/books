import { MIGRATIONS } from './schema.js';
import type { Db } from './sql.js';

/**
 * Brings the database up to date. Each migration and its record in
 * _migrations go in one transaction, so a half-applied migration can't
 * happen; if two cold starts race, the loser fails and the next call
 * sees the work done.
 */
export async function migrate(db: Db): Promise<void> {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)'
    )
    .run();
  const done = async () =>
    new Set(
      (
        await db.prepare('SELECT name FROM _migrations').all<{ name: string }>()
      ).results.map((r) => r.name)
    );
  let applied = await done();
  for (const m of MIGRATIONS) {
    if (applied.has(m.name)) continue;
    try {
      await db.batch([
        ...m.statements.map((s) => db.prepare(s)),
        db
          .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
          .bind(m.name, Date.now()),
      ]);
    } catch (error) {
      applied = await done();
      if (!applied.has(m.name)) throw error;
    }
  }
}
