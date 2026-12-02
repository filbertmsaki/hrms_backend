import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md): deletes the system
 * roles that were replaced. Anything still pointing at a retired role is moved
 * to its replacement in the same company first:
 *   - remaining assignments (FINANCE holders already got PAYROLL_OFFICER;
 *     BRANCH_MANAGER holders keep branch reach),
 *   - workflow steps, leave approval rules, report recipients,
 *   - role ids chosen in onboarding requests / provisioning operations (JSON).
 * A retired role whose company has no replacement is left untouched.
 * Everything removed is recorded in role_retire_backup so down() restores it.
 */

const RETIRED: Array<{ from: string; to: string; scopeType: string | null }> = [
  { from: 'HR_MANAGER', to: 'HR_ADMIN', scopeType: null },
  { from: 'IT_ADMIN', to: 'SYSTEM_ADMIN', scopeType: null },
  { from: 'DEPARTMENT_MANAGER', to: 'MANAGER', scopeType: null },
  { from: 'BRANCH_MANAGER', to: 'MANAGER', scopeType: 'branch' },
  { from: 'ATTENDANCE_ADMIN', to: 'TIME_OFFICER', scopeType: null },
  { from: 'LEAVE_ADMIN', to: 'TIME_OFFICER', scopeType: null },
  { from: 'MANAGEMENT', to: 'VIEWER', scopeType: null },
  { from: 'FINANCE', to: 'PAYROLL_OFFICER', scopeType: null },
];

/** Columns holding role ids, frozen 2026-12-02. */
const ROLE_REFERENCES: Array<{ table: string; column: string }> = [
  { table: 'leave_approval_workflow_steps', column: 'role_id' },
  { table: 'leave_management_approval_rules', column: 'role_id' },
  { table: 'offboarding_workflow_steps', column: 'role_id' },
  { table: 'onboarding_workflow_steps', column: 'assigned_role_id' },
  { table: 'report_template_recipients', column: 'role_id' },
];

/** JSON documents holding chosen role ids: table, json column, path to the id array. */
const JSON_ROLE_LISTS: Array<{
  table: string;
  column: string;
  path: string[];
}> = [
  {
    table: 'onboarding_requests',
    column: 'metadata',
    path: ['provisioning', 'role_ids'],
  },
  {
    table: 'onboarding_provisioning_operations',
    column: 'payload',
    path: ['provisioning', 'role_ids'],
  },
];

const PAIRS = `
  SELECT source."id" AS source_id, target."id" AS target_id
  FROM "roles" source
  JOIN "roles" target ON target."company_id" = source."company_id" AND target."name" = $2
    AND target."is_system_generated" = true
  WHERE source."name" = $1 AND source."company_id" IS NOT NULL AND source."is_system_generated" = true`;

export class RetireDeprecatedSystemRoles1798100400000 implements MigrationInterface {
  name = 'RetireDeprecatedSystemRoles1798100400000';

  private async tableExists(queryRunner: QueryRunner, table: string) {
    const [{ exists }] = (await queryRunner.query(
      `SELECT to_regclass($1) IS NOT NULL AS "exists"`,
      [`public.${table}`],
    )) as Array<{ exists: boolean }>;
    return exists;
  }

  /** 'json' or 'jsonb' when the column exists, otherwise null. */
  private async columnType(
    queryRunner: QueryRunner,
    table: string,
    column: string,
  ): Promise<'json' | 'jsonb' | null> {
    const rows = (await queryRunner.query(
      `SELECT data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
      [table, column],
    )) as Array<{ data_type: string }>;
    const type = rows[0]?.data_type;
    return type === 'json' || type === 'jsonb' ? type : null;
  }

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "role_retire_backup" (
        "id" SERIAL PRIMARY KEY,
        "kind" varchar(30) NOT NULL,
        "role_id" integer,
        "table_name" varchar(100),
        "column_name" varchar(100),
        "row_id" integer,
        "old_value" integer,
        "payload" jsonb
      )`);

    // Snapshot every assignment of every member who holds a retired role, so
    // down() can put those members back exactly as they were.
    await queryRunner.query(
      `INSERT INTO "role_retire_backup" ("kind", "row_id", "payload")
       SELECT 'snapshot', assignment."company_user_id", to_jsonb(assignment.*)
       FROM "company_user_roles" assignment
       WHERE assignment."company_user_id" IN (
         SELECT held."company_user_id" FROM "company_user_roles" held
         JOIN "roles" role ON role."id" = held."role_id"
         WHERE role."name" = ANY($1::varchar[]) AND role."company_id" IS NOT NULL
           AND role."is_system_generated" = true
       )`,
      [RETIRED.map((retired) => retired.from)],
    );

    for (const retired of RETIRED) {
      const params = [retired.from, retired.to];

      // Remaining assignments move to the replacement (wider reach / longer validity wins).
      await queryRunner.query(
        `WITH pairs AS (${PAIRS})
         INSERT INTO "company_user_roles"
           ("company_user_id", "role_id", "scope_type", "scope_ids", "valid_from", "valid_to", "assigned_by_user_id", "reason")
         SELECT moving."company_user_id", pairs.target_id,
           COALESCE(moving."scope_type", $3::varchar), moving."scope_ids",
           moving."valid_from", moving."valid_to", moving."assigned_by_user_id",
           COALESCE(moving."reason", 'Moved from retired role ' || $1)
         FROM pairs JOIN "company_user_roles" moving ON moving."role_id" = pairs.source_id
         ON CONFLICT ("company_user_id", "role_id") DO UPDATE SET
           "scope_type" = CASE
             WHEN array_position(ARRAY['self','team','department','branch','company']::varchar[], EXCLUDED."scope_type")
                > COALESCE(array_position(ARRAY['self','team','department','branch','company']::varchar[], "company_user_roles"."scope_type"), 0)
             THEN EXCLUDED."scope_type" ELSE "company_user_roles"."scope_type" END,
           "valid_from" = CASE WHEN "company_user_roles"."valid_from" IS NULL OR EXCLUDED."valid_from" IS NULL
             THEN NULL ELSE LEAST("company_user_roles"."valid_from", EXCLUDED."valid_from") END,
           "valid_to" = CASE WHEN "company_user_roles"."valid_to" IS NULL OR EXCLUDED."valid_to" IS NULL
             THEN NULL ELSE GREATEST("company_user_roles"."valid_to", EXCLUDED."valid_to") END`,
        [retired.from, retired.to, retired.scopeType],
      );

      // Column references.
      for (const reference of ROLE_REFERENCES) {
        if (!(await this.tableExists(queryRunner, reference.table))) continue;
        await queryRunner.query(
          `WITH pairs AS (${PAIRS}), moved AS (
             UPDATE "${reference.table}" row_ref SET "${reference.column}" = pairs.target_id
             FROM pairs WHERE row_ref."${reference.column}" = pairs.source_id
             RETURNING row_ref."id", pairs.source_id
           )
           INSERT INTO "role_retire_backup" ("kind", "table_name", "column_name", "row_id", "old_value")
           SELECT 'reference', $3, $4, moved."id", moved.source_id FROM moved`,
          [...params, reference.table, reference.column],
        );
      }

      // Role ids chosen in onboarding JSON (columns may be json or jsonb).
      for (const list of JSON_ROLE_LISTS) {
        const type = await this.columnType(
          queryRunner,
          list.table,
          list.column,
        );
        if (!type) continue;
        const path = `{${list.path.join(',')}}`;
        const doc = `doc."${list.column}"::jsonb`;
        await queryRunner.query(
          `WITH pairs AS (${PAIRS}), touched AS (
             SELECT DISTINCT doc."id", ${doc} AS old_doc
             FROM "${list.table}" doc, pairs
             WHERE jsonb_typeof(${doc} #> $3::text[]) = 'array'
               AND ${doc} #> $3::text[] @> to_jsonb(ARRAY[pairs.source_id])
           ), saved AS (
             INSERT INTO "role_retire_backup" ("kind", "table_name", "column_name", "row_id", "payload")
             SELECT 'json', $4, $5, touched."id", touched.old_doc FROM touched
             RETURNING "row_id"
           )
           UPDATE "${list.table}" doc SET "${list.column}" = (jsonb_set(
             ${doc}, $3::text[],
             (SELECT jsonb_agg(DISTINCT COALESCE(pairs.target_id, value::int))
              FROM jsonb_array_elements_text(${doc} #> $3::text[]) value
              LEFT JOIN pairs ON pairs.source_id = value::int)))::${type}
           FROM touched WHERE doc."id" = touched."id"`,
          [...params, path, list.table, list.column],
        );
      }

      // Back up and delete the retired role (assignments and grants cascade).
      await queryRunner.query(
        `WITH pairs AS (${PAIRS})
         INSERT INTO "role_retire_backup" ("kind", "role_id", "payload")
         SELECT 'role', role."id", jsonb_build_object(
           'role', to_jsonb(role.*),
           'permission_ids', COALESCE((SELECT jsonb_agg(grant_row."permissionsId") FROM "permission_role" grant_row
                                        WHERE grant_row."rolesId" = role."id"), '[]'::jsonb))
         FROM pairs JOIN "roles" role ON role."id" = pairs.source_id`,
        params,
      );
      await queryRunner.query(
        `WITH pairs AS (${PAIRS})
         DELETE FROM "roles" role USING pairs WHERE role."id" = pairs.source_id`,
        params,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Recreate retired roles with their ids and grants.
    await queryRunner.query(`
      INSERT INTO "roles" ("id", "name", "display_name", "description", "company_id", "is_system_generated", "created_at", "updated_at")
      SELECT (r->>'id')::int, r->>'name', r->>'display_name', r->>'description', (r->>'company_id')::int,
        (r->>'is_system_generated')::boolean, (r->>'created_at')::timestamp, (r->>'updated_at')::timestamp
      FROM (SELECT "payload"->'role' AS r FROM "role_retire_backup" WHERE "kind" = 'role') rows
      ON CONFLICT DO NOTHING`);
    await queryRunner.query(`
      INSERT INTO "permission_role" ("rolesId", "permissionsId")
      SELECT backup."role_id", permission_id::int
      FROM "role_retire_backup" backup,
        jsonb_array_elements_text(backup."payload"->'permission_ids') permission_id
      WHERE backup."kind" = 'role'
      ON CONFLICT DO NOTHING`);

    // JSON lists and column references.
    for (const list of JSON_ROLE_LISTS) {
      const type = await this.columnType(queryRunner, list.table, list.column);
      if (!type) continue;
      await queryRunner.query(
        `UPDATE "${list.table}" doc SET "${list.column}" = backup."payload"::${type}
         FROM (SELECT DISTINCT ON ("row_id") "row_id", "payload" FROM "role_retire_backup"
               WHERE "kind" = 'json' AND "table_name" = $1 ORDER BY "row_id", "id") backup
         WHERE doc."id" = backup."row_id"`,
        [list.table],
      );
    }
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN SELECT * FROM "role_retire_backup" WHERE "kind" = 'reference' ORDER BY "id" DESC LOOP
          EXECUTE format('UPDATE %I SET %I = $1 WHERE "id" = $2', r."table_name", r."column_name")
            USING r."old_value", r."row_id";
        END LOOP;
      END $$`);

    // Assignments: put the affected members back exactly as snapshotted.
    await queryRunner.query(`
      DELETE FROM "company_user_roles"
      WHERE "company_user_id" IN (SELECT DISTINCT "row_id" FROM "role_retire_backup" WHERE "kind" = 'snapshot')`);
    await queryRunner.query(`
      INSERT INTO "company_user_roles"
        ("id", "company_user_id", "role_id", "scope_type", "scope_ids", "valid_from", "valid_to",
         "assigned_by_user_id", "reason", "created_at")
      SELECT (p->>'id')::int, (p->>'company_user_id')::int, (p->>'role_id')::int, p->>'scope_type',
        CASE WHEN p->'scope_ids' = 'null'::jsonb THEN NULL
             ELSE ARRAY(SELECT jsonb_array_elements_text(p->'scope_ids')::int) END,
        (p->>'valid_from')::date, (p->>'valid_to')::date,
        (p->>'assigned_by_user_id')::int, p->>'reason', (p->>'created_at')::timestamp
      FROM (SELECT "payload" AS p FROM "role_retire_backup" WHERE "kind" = 'snapshot') rows
      ON CONFLICT DO NOTHING`);

    await queryRunner.query(`DROP TABLE "role_retire_backup"`);
  }
}
