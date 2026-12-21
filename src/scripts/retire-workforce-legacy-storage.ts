import type { EntityManager } from 'typeorm';
import { AppDataSource } from '../database/data-source';

const projections = [
  'attendance_scope_assignments',
  'shift_assignments',
  'employee_timetables',
  'shift_schedules',
  'employee_work_schedules',
] as const;
const rollbackTables = projections.map((name) => `${name}_pre_cutover`);

export async function retireWorkforceLegacyStorage(
  manager: EntityManager,
  apply: boolean,
) {
  if (apply && !manager.queryRunner?.isTransactionActive) {
    throw new Error(
      'Workforce storage retirement requires an active transaction.',
    );
  }
  if (apply) {
    await manager.query("SET LOCAL lock_timeout = '5s'");
    await manager.query(
      'LOCK TABLE workforce_assignments, workforce_schedule_entries, workforce_schedule_overrides IN ACCESS EXCLUSIVE MODE',
    );
  }

  const [database] = await manager.query<
    { database: string; schema: string; direct_writes: boolean }[]
  >(`
    SELECT current_database() AS database, current_schema() AS schema,
      to_regprocedure('assign_workforce_assignment_key()') IS NOT NULL
      AND to_regprocedure('assign_workforce_schedule_entry_key()') IS NOT NULL AS direct_writes`);
  if (!database.direct_writes)
    throw new Error(
      'Apply the direct workforce storage migration before retirement.',
    );

  const objects = await manager.query<{ name: string; kind: string }[]>(
    `
    SELECT c.relname AS name, c.relkind::text AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=current_schema() AND c.relname=ANY($1)`,
    [[...projections, ...rollbackTables]],
  );
  const present = new Map(objects.map(({ name, kind }) => [name, kind]));
  for (const name of projections) {
    if (present.has(name) && present.get(name) !== 'v')
      throw new Error(`${name} is not a legacy view.`);
  }
  if (apply) {
    for (const name of rollbackTables) {
      if (present.has(name))
        await manager.query(`LOCK TABLE ${name} IN ACCESS EXCLUSIVE MODE`);
    }
  }
  const populated: string[] = [];
  for (const name of rollbackTables) {
    if (!present.has(name)) continue;
    if (present.get(name) !== 'r')
      throw new Error(`${name} is not a legacy rollback table.`);
    const [data] = await manager.query<{ found: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM ${name}) AS found`,
    );
    if (data.found) populated.push(name);
  }

  const overlaps = await manager.query<
    { company_id: number; kind: string; active: boolean; count: number }[]
  >(`
    SELECT company_id, 'assignment' AS kind,
      upper_inf(shared_dates) OR upper(shared_dates)>workforce_company_today(company_id) AS active,
      count(*)::int AS count
    FROM workforce_assignment_conflicts
    GROUP BY company_id,active
    UNION ALL
    SELECT company_id, 'override', upper_inf(shared_dates) OR upper(shared_dates)>workforce_company_today(company_id), count(*)::int
    FROM workforce_override_conflicts
    GROUP BY company_id,3
    ORDER BY company_id,kind`);
  const conflicts = overlaps.filter(({ active }) => active);
  const historicalConflicts = overlaps.filter(({ active }) => !active);
  const report = {
    database: database.database,
    schema: database.schema,
    objects,
    conflicts,
    historicalConflicts,
    populated,
  };
  if (!apply || !objects.length) return { ...report, retired: false };
  if (conflicts.length || populated.length)
    throw new Error(`Retirement blocked. ${JSON.stringify(report)}`);

  await manager.query(`
    ALTER SEQUENCE shift_assignments_id_seq OWNED BY workforce_assignments.id;
    ALTER SEQUENCE employee_timetables_id_seq OWNED BY workforce_assignments.id;
    ALTER SEQUENCE shift_schedules_id_seq OWNED BY workforce_schedule_entries.id;
    ALTER SEQUENCE employee_work_schedules_id_seq OWNED BY workforce_schedule_entries.id;
    DROP VIEW IF EXISTS ${projections.join(', ')};
    DROP TABLE IF EXISTS ${rollbackTables.join(', ')};
  `);
  return { ...report, retired: true };
}

async function main() {
  const args = process.argv.slice(2);
  const databaseOption = args.indexOf('--database');
  const target = databaseOption === -1 ? undefined : args[databaseOption + 1];
  const apply = args.includes('--apply');
  if (
    !target ||
    target.startsWith('--') ||
    args.some((arg) => !['--database', target, '--apply'].includes(arg))
  ) {
    throw new Error(
      'Usage: npm run workforce:retire-legacy -- --database <database-name> [--apply]',
    );
  }
  await AppDataSource.initialize();
  try {
    const report = await AppDataSource.transaction(async (manager) => {
      const [actual] = await manager.query<{ database: string }[]>(
        'SELECT current_database() AS database',
      );
      if (actual.database !== target)
        throw new Error(`Connected to ${actual.database}; expected ${target}.`);
      return retireWorkforceLegacyStorage(manager, apply);
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await AppDataSource.destroy();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
