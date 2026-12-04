import { applyD1Migrations, env } from 'cloudflare:test';

type Migrations = Parameters<typeof applyD1Migrations>[1];
const bindings = env as unknown as {
  DB: D1Database;
  TEST_MIGRATIONS: Migrations;
};

await applyD1Migrations(bindings.DB, bindings.TEST_MIGRATIONS);
