import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DataSource, type EntityManager } from 'typeorm';
import { applyCommandEnv } from './load-command-env';
import { createAppDataSourceOptions } from './typeorm-options';
import {
  LEGACY_PAYROLL_TABLES,
  ReplacePayrollWithConfigurationSetup1798660000000,
} from './migrations/1798660000000-ReplacePayrollWithConfigurationSetup';
import { AddOrganizationFoundation1799000390000 } from './migrations/1799000390000-AddOrganizationFoundation';
import { AddOrganizationAccess1799000400000 } from './migrations/1799000400000-AddOrganizationAccess';
import { AddCompanyNotificationBroadcasts1799000410000 } from './migrations/1799000410000-AddCompanyNotificationBroadcasts';
import { VerifyIntercompanyEmployment1799000410000 } from './migrations/1799000410000-VerifyIntercompanyEmployment';
import { AddAssetInventory1799000420000 } from './migrations/1799000420000-AddAssetInventory';
import { TrackCompanyOperationsRuns1799000420000 } from './migrations/1799000420000-TrackCompanyOperationsRuns';
import { AddAssetCategoriesAndBatches1799000430000 } from './migrations/1799000430000-AddAssetCategoriesAndBatches';
import { EnforcePayrollCompanyOwnership1799000430000 } from './migrations/1799000430000-EnforcePayrollCompanyOwnership';

const ownershipTables = [
  'employees',
  'payroll_calendars',
  'payroll_periods',
  'payroll_runs',
  'employee_bank_accounts',
  'employee_compensation_versions',
  'employee_payroll_enrollments',
  'employee_payroll_period_inputs',
  'published_payslips',
];

const ownershipConstraints = [
  ['payroll_calendars', 'UQ_payroll_calendar_owner'],
  ['employee_bank_accounts', 'UQ_employee_bank_account_owner'],
  ['employee_compensation_versions', 'UQ_employee_compensation_owner'],
  ['employee_compensation_versions', 'FK_employee_compensation_owner'],
  ['payroll_periods', 'FK_payroll_period_calendar_owner'],
  ['employee_payroll_enrollments', 'FK_payroll_enrollment_employee_owner'],
  ['employee_payroll_enrollments', 'FK_payroll_enrollment_calendar_owner'],
  ['employee_payroll_enrollments', 'FK_payroll_enrollment_bank_owner'],
  ['employee_payroll_enrollments', 'FK_payroll_enrollment_compensation_owner'],
  ['payroll_runs', 'FK_payroll_run_period_owner'],
  ['employee_payroll_period_inputs', 'FK_payroll_input_employee_owner'],
  ['employee_payroll_period_inputs', 'FK_payroll_input_period_owner'],
  ['employee_payroll_period_inputs', 'FK_payroll_input_source_period_owner'],
  ['published_payslips', 'FK_payslip_employee_owner'],
].map(([table, constraint]) => `${table}.${constraint}`);

const milestones = [
  {
    migration: AddOrganizationFoundation1799000390000,
    tables: ['organizations'],
    columns: ['companies.organization_id'],
  },
  {
    migration: AddOrganizationAccess1799000400000,
    tables: ['organization_appointments', 'organization_appointment_companies'],
    columns: ['auth_sessions.company_context_version'],
  },
  {
    migration: VerifyIntercompanyEmployment1799000410000,
    sharedTimestampWith: AddCompanyNotificationBroadcasts1799000410000,
    tables: ['organization_people', 'organization_person_employments'],
  },
  {
    migration: TrackCompanyOperationsRuns1799000420000,
    sharedTimestampWith: AddAssetInventory1799000420000,
    tables: ['company_operations_runs'],
  },
  {
    migration: EnforcePayrollCompanyOwnership1799000430000,
    sharedTimestampWith: AddAssetCategoriesAndBatches1799000430000,
    constraints: ownershipConstraints,
  },
];
const replacement = ReplacePayrollWithConfigurationSetup1798660000000.name;

async function checkLegacyPayroll(manager: EntityManager, tables: Set<string>) {
  const populated: string[] = [];
  for (const table of LEGACY_PAYROLL_TABLES) {
    if (!tables.has(table)) continue;
    const [result] = await manager.query<{ present: boolean }[]>(
      `SELECT EXISTS (SELECT FROM public."${table}") AS present`,
    );
    if (result.present) populated.push(table);
  }
  if (populated.length)
    throw new Error(
      'The pending payroll replacement would drop populated legacy tables. ' +
        'Reconcile and preserve the data with Finance before changing the schema. ' +
        populated.join(', '),
    );
}

export async function checkCompanyRelease(
  source: DataSource,
  afterMigration: boolean,
) {
  const registered = new Set(
    source.migrations.map(
      (migration) => migration.name ?? migration.constructor.name,
    ),
  );
  if (
    !registered.has(replacement) ||
    milestones.some(({ migration }) => !registered.has(migration.name))
  )
    throw new Error('The release is missing required TypeORM migrations.');

  return source.transaction('REPEATABLE READ', async (manager) => {
    await manager.query('SET TRANSACTION READ ONLY');
    await manager.query('SET LOCAL search_path TO public');
    const names = await manager.query<{ tablename: string }[]>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    );
    const tables = new Set(names.map(({ tablename }) => tablename));
    if (!tables.has('migrations') && tables.size > 0)
      throw new Error(
        'The public schema contains tables without an HRMS migration ledger.',
      );
    const ledger = tables.has('migrations')
      ? await manager.query<{ timestamp: string; name: string }[]>(
          'SELECT timestamp::text AS timestamp, name FROM public.migrations ORDER BY id',
        )
      : [];
    const applied = new Set(ledger.map(({ name }) => name));
    const columnRows = await manager.query<{ key: string }[]>(`
      SELECT table_name || '.' || column_name AS key
      FROM information_schema.columns WHERE table_schema = 'public'
        AND table_name IN ('companies', 'auth_sessions')
    `);
    const columns = new Set(columnRows.map(({ key }) => key));
    const constraintRows = await manager.query<
      { key: string; validated: boolean }[]
    >(
      `
      SELECT r.relname || '.' || c.conname AS key, c.convalidated AS validated
      FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = 'public' AND r.relname = ANY($1::text[])
    `,
      [ownershipTables],
    );
    const constraints = new Map(
      constraintRows.map(({ key, validated }) => [key, validated]),
    );

    const pending: string[] = [];
    for (const milestone of milestones) {
      const name = milestone.migration.name;
      const timestamp = name.slice(-13);
      // Both branches may already have recorded these migrations. TypeORM
      // tracks each by name, so keep both identities and reject unknown peers.
      const allowedNames = new Set([name]);
      if (milestone.sharedTimestampWith) {
        allowedNames.add(milestone.sharedTimestampWith.name);
      }
      const sameVersion = ledger.filter(
        (row) => row.timestamp === timestamp || allowedNames.has(row.name),
      );
      if (
        new Set(sameVersion.map((row) => row.name)).size !==
          sameVersion.length ||
        sameVersion.some(
          (row) => !allowedNames.has(row.name) || row.timestamp !== timestamp,
        )
      )
        throw new Error(`Conflicting release migration history for ${name}.`);
      const objects = [
        ...(milestone.tables ?? []).map((table) => tables.has(table)),
        ...(milestone.columns ?? []).map((column) => columns.has(column)),
        ...(milestone.constraints ?? []).map((constraint) =>
          constraints.has(constraint),
        ),
      ];
      if (!applied.has(name)) {
        if (objects.some(Boolean))
          throw new Error(
            `Release schema objects exist without migration ${name}.`,
          );
        pending.push(name);
      } else if (
        pending.length ||
        !objects.every(Boolean) ||
        (milestone.constraints ?? []).some(
          (constraint) => !constraints.get(constraint),
        )
      ) {
        throw new Error(
          `Release schema or ordering does not match applied migration ${name}.`,
        );
      }
    }
    if (afterMigration && pending.length)
      throw new Error(
        `Required release migrations are still pending: ${pending.join(', ')}.`,
      );

    if (!applied.has(replacement)) await checkLegacyPayroll(manager, tables);
    if (
      pending.includes(EnforcePayrollCompanyOwnership1799000430000.name) &&
      ownershipTables.every((table) => tables.has(table)) &&
      applied.has(replacement)
    ) {
      const sql = await readFile(
        resolve(__dirname, '../../docs/payroll-company-ownership-check.sql'),
        'utf8',
      );
      const counts =
        await manager.query<{ relationship: string; mismatches: string }[]>(
          sql,
        );
      const issues = counts.filter(
        ({ mismatches }) => Number(mismatches) !== 0,
      );
      if (issues.length)
        throw new Error(
          'Resolve payroll ownership mismatches before migrating: ' +
            issues
              .map(
                ({ relationship, mismatches }) =>
                  `${relationship} (${mismatches})`,
              )
              .join(', '),
        );
    }

    return {
      phase: afterMigration ? 'after-migration' : 'before-migration',
      appliedCompanyMigrations: milestones.length - pending.length,
      pending,
      validatedPayrollOwnershipConstraints: ownershipConstraints.filter(
        (name) => constraints.get(name),
      ).length,
    };
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--after-migration'))
    throw new Error('Usage: company-release-preflight [--after-migration]');
  const options = createAppDataSourceOptions(applyCommandEnv());
  if (options.type !== 'postgres')
    throw new Error('Company release checks require PostgreSQL.');
  const source = new DataSource({
    ...options,
    migrationsRun: false,
    installExtensions: false,
  });
  await source.initialize();
  try {
    console.log(
      JSON.stringify(await checkCompanyRelease(source, args.length === 1)),
    );
  } finally {
    await source.destroy();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message =
      error instanceof Error
        ? error.message
        : 'Unexpected database check failure.';
    console.error(`Company release preflight failed. ${message}`);
    process.exitCode = 1;
  });
}
