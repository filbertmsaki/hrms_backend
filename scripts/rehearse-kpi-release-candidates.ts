import { DataSource } from 'typeorm';
import { createAppDataSourceOptions } from '../src/database/typeorm-options';
import { loadCommandEnv } from '../src/database/load-command-env';
import {
  KPI_RELEASE_MIGRATIONS,
  KPI_RELEASE_TABLES,
  KPI_RELEASE_TRIGGERS,
} from '../src/database/kpi-uat-preflight';

async function main(): Promise<void> {
  const env = loadCommandEnv(process.env);
  const dbName = process.env.DB_NAME;
  const host = process.env.DB_HOST;
  if (
    !dbName?.startsWith('hrms_kpi_release_rehearsal_') ||
    !host ||
    !['localhost', '127.0.0.1', '::1', '/var/run/postgresql'].includes(host) ||
    env.DB_NAME !== dbName ||
    env.DB_HOST !== host
  ) {
    throw new Error(
      'Rehearsal requires an explicitly selected, dedicated local database',
    );
  }

  const options = createAppDataSourceOptions({ ...env, NODE_ENV: 'test' });
  const db = new DataSource({ ...options, migrationsRun: false });
  await db.initialize();
  try {
    const existing = await db.query<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    if (existing[0].count !== 0) {
      throw new Error('Fresh-install rehearsal database must be empty');
    }
    const applied = await db.runMigrations({ transaction: 'all' });
    for (const [timestamp, name] of KPI_RELEASE_MIGRATIONS) {
      if (
        !applied.some(
          (m) => m.name === name && m.timestamp === Number(timestamp),
        )
      ) {
        throw new Error(`Fresh install did not apply ${name}`);
      }
    }
    const repeated = await db.runMigrations({ transaction: 'all' });
    if (repeated.length) {
      throw new Error(
        `Second pass unexpectedly applied: ${repeated.map((m) => m.name).join(', ')}`,
      );
    }
    const tables = await db.query<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name = ANY($1)`,
      [KPI_RELEASE_TABLES],
    );
    const constraints = await db.query<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relnamespace = 'public'::regnamespace
       AND t.relname = ANY($1)`,
      [KPI_RELEASE_TABLES],
    );
    const triggers = await db.query<Array<{ count: number }>>(
      `SELECT count(DISTINCT g.tgname)::int AS count FROM pg_trigger g
       JOIN pg_class t ON t.oid = g.tgrelid
       WHERE t.relnamespace = 'public'::regnamespace
       AND t.relname = ANY($1) AND g.tgname = ANY($2) AND NOT g.tgisinternal`,
      [KPI_RELEASE_TABLES, KPI_RELEASE_TRIGGERS],
    );
    if (
      tables[0].count !== KPI_RELEASE_TABLES.length ||
      constraints[0].count < 50 ||
      triggers[0].count !== KPI_RELEASE_TRIGGERS.length
    ) {
      throw new Error(
        `Unexpected KPI schema shape: ${tables[0].count} tables, ${constraints[0].count} constraints, ${triggers[0].count} triggers`,
      );
    }
    console.log(
      `Fresh install applied ${applied.length} migrations, including all ${KPI_RELEASE_MIGRATIONS.length} reviewed KPI migrations. Second pass applied none.`,
    );
    console.log(
      `KPI schema: ${tables[0].count} tables, ${constraints[0].count} constraints, ${triggers[0].count} triggers`,
    );
  } finally {
    await db.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Unknown rehearsal failure',
  );
  process.exitCode = 1;
});
