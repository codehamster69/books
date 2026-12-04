/**
 * The small database interface the server uses (prepare, bind, first, all,
 * run, batch), with one implementation on top of libSQL / Turso.
 *
 * `batch` runs every statement in one write transaction: all or nothing,
 * and nothing else writes in between. The exactly-once rules in orders.ts
 * and reseller.ts depend on that.
 */

export type Value = string | number | null;

export interface RunResult<T = Record<string, unknown>> {
  results: T[];
  meta: { changes: number };
}

export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<RunResult<T>>;
  run(): Promise<RunResult>;
}

export interface Db {
  prepare(sql: string): Statement;
  batch<T = Record<string, unknown>>(
    statements: Statement[]
  ): Promise<RunResult<T>[]>;
}

/** The parts of @libsql/client's Client used here. */
export interface LibsqlClient {
  execute(stmt: { sql: string; args: Value[] }): Promise<LibsqlResult>;
  batch(
    stmts: { sql: string; args: Value[] }[],
    mode: 'write'
  ): Promise<LibsqlResult[]>;
}

interface LibsqlResult {
  columns: string[];
  rows: ArrayLike<unknown>[];
  rowsAffected: number;
}

function toValue(v: unknown): Value {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number(v);
  throw new TypeError(`Cannot store a ${typeof v} in the database.`);
}

function toResult<T>(r: LibsqlResult): RunResult<T> {
  const results = r.rows.map((row) => {
    const o: Record<string, unknown> = {};
    r.columns.forEach((c, i) => {
      const v = row[i];
      o[c] = typeof v === 'bigint' ? Number(v) : v;
    });
    return o as T;
  });
  return { results, meta: { changes: r.rowsAffected } };
}

class LibsqlStatement implements Statement {
  constructor(
    readonly client: LibsqlClient,
    readonly sql: string,
    readonly args: Value[] = []
  ) {}

  bind(...values: unknown[]): Statement {
    return new LibsqlStatement(this.client, this.sql, values.map(toValue));
  }

  async all<T>(): Promise<RunResult<T>> {
    return toResult<T>(
      await this.client.execute({ sql: this.sql, args: this.args })
    );
  }

  async first<T>(): Promise<T | null> {
    return (await this.all<T>()).results[0] ?? null;
  }

  run(): Promise<RunResult> {
    return this.all();
  }
}

export function libsqlDb(client: LibsqlClient): Db {
  return {
    prepare: (sql) => new LibsqlStatement(client, sql),
    async batch<T>(statements: Statement[]) {
      const stmts = statements.map((s) => {
        if (!(s instanceof LibsqlStatement) || s.client !== client) {
          throw new TypeError('Statement belongs to another database.');
        }
        return { sql: s.sql, args: s.args };
      });
      const results = await client.batch(stmts, 'write');
      return results.map((r) => toResult<T>(r));
    },
  };
}
