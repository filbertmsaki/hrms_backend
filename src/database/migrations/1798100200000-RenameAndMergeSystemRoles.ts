import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md).
 *
 * Renames system roles in place (role ids, and therefore every workflow step
 * that points at them, stay valid):
 *   HR_MANAGER -> HR_ADMIN, IT_ADMIN -> SYSTEM_ADMIN,
 *   DEPARTMENT_MANAGER -> MANAGER, ATTENDANCE_ADMIN -> TIME_OFFICER,
 *   MANAGEMENT -> VIEWER
 * and merges the roles that disappear into them:
 *   BRANCH_MANAGER -> MANAGER (assignments keep branch reach via scope_type)
 *   LEAVE_ADMIN -> TIME_OFFICER
 * For a merge the target receives the source's permissions (except
 * data_scope:*), the source's assignments and its workflow/report references.
 * The emptied source role stays (marked deprecated) until it is removed.
 *
 * Every moved assignment and repointed reference is recorded in
 * role_merge_backup so down() restores the exact previous state.
 */

const RENAMES: Array<{
  from: string;
  to: string;
  displayName: string;
  description: string;
}> = [
  {
    from: 'HR_MANAGER',
    to: 'HR_ADMIN',
    displayName: 'HR Admin',
    description:
      'Manages HR operations: employees, leave, attendance, onboarding, offboarding, shifts, and reports.',
  },
  {
    from: 'IT_ADMIN',
    to: 'SYSTEM_ADMIN',
    displayName: 'System Administrator',
    description:
      'Manages user accounts, authentication, access-control devices and technical security configuration.',
  },
  {
    from: 'DEPARTMENT_MANAGER',
    to: 'MANAGER',
    displayName: 'Manager',
    description:
      'Approves and oversees their team: leave, attendance corrections, shift changes, workflow steps and staff loan reviews. Reach is set per assignment (team, department or branch). No HR lifecycle powers.',
  },
  {
    from: 'ATTENDANCE_ADMIN',
    to: 'TIME_OFFICER',
    displayName: 'Time & Leave Officer',
    description:
      'Runs attendance and leave: shifts, timetables, devices, attendance processing and corrections, leave balances, types, policies, workflows and HR leave approvals.',
  },
  {
    from: 'MANAGEMENT',
    to: 'VIEWER',
    displayName: 'Viewer',
    description:
      'Company-wide read-only access to management dashboards, productivity and reports.',
  },
];

/** Source -> target, and the scope moved assignments get when the target's default reach differs. */
const MERGES: Array<{ from: string; to: string; scopeType: string | null }> = [
  { from: 'BRANCH_MANAGER', to: 'MANAGER', scopeType: 'branch' },
  { from: 'LEAVE_ADMIN', to: 'TIME_OFFICER', scopeType: null },
  // A rename blocked because the target already existed becomes a merge.
  ...RENAMES.map((rename) => ({
    from: rename.from,
    to: rename.to,
    scopeType: null,
  })),
];

/** Columns holding role ids (FK or not), frozen 2026-12-02. */
const ROLE_REFERENCES: Array<{ table: string; column: string }> = [
  { table: 'leave_approval_workflow_steps', column: 'role_id' },
  { table: 'leave_management_approval_rules', column: 'role_id' },
  { table: 'offboarding_workflow_steps', column: 'role_id' },
  { table: 'onboarding_workflow_steps', column: 'assigned_role_id' },
  { table: 'report_template_recipients', column: 'role_id' },
];

const SCOPE_RANK = `ARRAY['self','team','department','branch','company']::varchar[]`;

export class RenameAndMergeSystemRoles1798100200000 implements MigrationInterface {
  name = 'RenameAndMergeSystemRoles1798100200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "role_merge_backup" (
        "id" SERIAL PRIMARY KEY,
        "kind" varchar(30) NOT NULL,
        "role_id" integer,
        "old_name" varchar(50),
        "old_display_name" varchar(100),
        "old_description" text,
        "table_name" varchar(100),
        "column_name" varchar(100),
        "row_id" integer,
        "old_value" integer,
        "payload" jsonb
      )`);

    // 1. Rename in place where the target name is free in that company.
    for (const rename of RENAMES) {
      await queryRunner.query(
        `INSERT INTO "role_merge_backup" ("kind", "role_id", "old_name", "old_display_name", "old_description")
         SELECT 'rename', role."id", role."name", role."display_name", role."description"
         FROM "roles" role
         WHERE role."name" = $1 AND role."company_id" IS NOT NULL AND role."is_system_generated" = true
           AND NOT EXISTS (SELECT 1 FROM "roles" other WHERE other."company_id" = role."company_id" AND other."name" = $2)`,
        [rename.from, rename.to],
      );
      await queryRunner.query(
        `UPDATE "roles" role SET "name" = $2, "display_name" = $3, "description" = $4
         WHERE role."id" IN (SELECT "role_id" FROM "role_merge_backup" WHERE "kind" = 'rename' AND "old_name" = $1)`,
        [rename.from, rename.to, rename.displayName, rename.description],
      );
    }

    // 2. Create a target that is still missing in a company where a merge source exists.
    const targets = new Map(RENAMES.map((rename) => [rename.to, rename]));
    for (const merge of MERGES) {
      const target = targets.get(merge.to)!;
      await queryRunner.query(
        `WITH created AS (
           INSERT INTO "roles" ("name", "display_name", "description", "company_id", "is_system_generated")
           SELECT $2::varchar, $3::varchar, $4::text, source."company_id", true
           FROM "roles" source
           WHERE source."name" = $1 AND source."company_id" IS NOT NULL AND source."is_system_generated" = true
             AND NOT EXISTS (SELECT 1 FROM "roles" other WHERE other."company_id" = source."company_id" AND other."name" = $2)
           RETURNING "id"
         )
         INSERT INTO "role_merge_backup" ("kind", "role_id") SELECT 'created', "id" FROM created`,
        [merge.from, merge.to, target.displayName, target.description],
      );
    }

    // 3. Merge sources into targets.
    for (const merge of MERGES) {
      const pairs = `
        SELECT source."id" AS source_id, target."id" AS target_id
        FROM "roles" source
        JOIN "roles" target ON target."company_id" = source."company_id" AND target."name" = $2
          AND target."is_system_generated" = true
        WHERE source."name" = $1 AND source."company_id" IS NOT NULL AND source."is_system_generated" = true`;

      // 3a. Permissions (never the source's built-in reach).
      await queryRunner.query(
        `WITH pairs AS (${pairs}), added AS (
           INSERT INTO "permission_role" ("rolesId", "permissionsId")
           SELECT pairs.target_id, grant_row."permissionsId"
           FROM pairs
           JOIN "permission_role" grant_row ON grant_row."rolesId" = pairs.source_id
           JOIN "permissions" permission ON permission."id" = grant_row."permissionsId"
           WHERE permission."name" NOT LIKE 'data_scope:%'
           ON CONFLICT DO NOTHING
           RETURNING "rolesId", "permissionsId"
         )
         INSERT INTO "role_merge_backup" ("kind", "role_id", "row_id")
         SELECT 'permission', "rolesId", "permissionsId" FROM added`,
        [merge.from, merge.to],
      );

      // 3b. Assignments: back up, then move (widening an existing target
      // assignment's reach if the source reached further), then delete.
      await queryRunner.query(
        `WITH pairs AS (${pairs})
         INSERT INTO "role_merge_backup" ("kind", "role_id", "payload")
         SELECT 'assignment', pairs.target_id, to_jsonb(assignment.*)
         FROM pairs JOIN "company_user_roles" assignment ON assignment."role_id" = pairs.source_id`,
        [merge.from, merge.to],
      );
      await queryRunner.query(
        `WITH pairs AS (${pairs})
         INSERT INTO "role_merge_backup" ("kind", "role_id", "payload")
         SELECT 'target-before', pairs.target_id, to_jsonb(existing.*)
         FROM pairs
         JOIN "company_user_roles" moving ON moving."role_id" = pairs.source_id
         JOIN "company_user_roles" existing ON existing."role_id" = pairs.target_id
           AND existing."company_user_id" = moving."company_user_id"`,
        [merge.from, merge.to],
      );
      await queryRunner.query(
        `WITH pairs AS (${pairs})
         INSERT INTO "company_user_roles"
           ("company_user_id", "role_id", "scope_type", "scope_ids", "valid_from", "valid_to", "assigned_by_user_id", "reason")
         SELECT moving."company_user_id", pairs.target_id,
           COALESCE(moving."scope_type", $3::varchar), moving."scope_ids",
           moving."valid_from", moving."valid_to", moving."assigned_by_user_id",
           COALESCE(moving."reason", 'Moved from ' || $1 || ' (role merge)')
         FROM pairs JOIN "company_user_roles" moving ON moving."role_id" = pairs.source_id
         ON CONFLICT ("company_user_id", "role_id") DO UPDATE SET
           "scope_type" = CASE
             WHEN array_position(${SCOPE_RANK}, EXCLUDED."scope_type")
                > COALESCE(array_position(${SCOPE_RANK}, "company_user_roles"."scope_type"), 0)
             THEN EXCLUDED."scope_type" ELSE "company_user_roles"."scope_type" END,
           "valid_from" = CASE WHEN "company_user_roles"."valid_from" IS NULL OR EXCLUDED."valid_from" IS NULL
             THEN NULL ELSE LEAST("company_user_roles"."valid_from", EXCLUDED."valid_from") END,
           "valid_to" = CASE WHEN "company_user_roles"."valid_to" IS NULL OR EXCLUDED."valid_to" IS NULL
             THEN NULL ELSE GREATEST("company_user_roles"."valid_to", EXCLUDED."valid_to") END`,
        [merge.from, merge.to, merge.scopeType],
      );
      await queryRunner.query(
        `WITH pairs AS (${pairs})
         DELETE FROM "company_user_roles" assignment USING pairs
         WHERE assignment."role_id" = pairs.source_id`,
        [merge.from, merge.to],
      );

      // 3c. Workflow steps and report recipients follow the role.
      for (const reference of ROLE_REFERENCES) {
        const [{ exists }] = (await queryRunner.query(
          `SELECT to_regclass($1) IS NOT NULL AS "exists"`,
          [`public.${reference.table}`],
        )) as Array<{ exists: boolean }>;
        if (!exists) continue;
        await queryRunner.query(
          `WITH pairs AS (${pairs}), moved AS (
             UPDATE "${reference.table}" row_ref SET "${reference.column}" = pairs.target_id
             FROM pairs WHERE row_ref."${reference.column}" = pairs.source_id
             RETURNING row_ref."id", pairs.source_id
           )
           INSERT INTO "role_merge_backup" ("kind", "table_name", "column_name", "row_id", "old_value")
           SELECT 'reference', $3, $4, moved."id", moved.source_id FROM moved`,
          [merge.from, merge.to, reference.table, reference.column],
        );
      }

      // 3d. Mark the emptied source as deprecated.
      await queryRunner.query(
        `INSERT INTO "role_merge_backup" ("kind", "role_id", "old_name", "old_display_name", "old_description")
         SELECT 'deprecated', source."id", source."name", source."display_name", source."description"
         FROM "roles" source
         WHERE source."name" = $1 AND source."company_id" IS NOT NULL AND source."is_system_generated" = true
           AND source."display_name" NOT LIKE '%(deprecated)'`,
        [merge.from],
      );
      await queryRunner.query(
        `UPDATE "roles" SET "display_name" = left("display_name", 85) || ' (deprecated)',
           "description" = 'Deprecated: replaced by ' || $2 || '. Kept without assignments until removal.'
         WHERE "name" = $1 AND "company_id" IS NOT NULL AND "is_system_generated" = true
           AND "display_name" NOT LIKE '%(deprecated)'`,
        [merge.from, merge.to],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Undo in reverse: references, assignments, permissions, created roles, names.
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN SELECT * FROM "role_merge_backup" WHERE "kind" = 'reference' ORDER BY "id" DESC LOOP
          EXECUTE format('UPDATE %I SET %I = $1 WHERE "id" = $2', r."table_name", r."column_name")
            USING r."old_value", r."row_id";
        END LOOP;
      END $$`);

    // Remove the moved assignments from the targets, then restore originals.
    await queryRunner.query(`
      DELETE FROM "company_user_roles" assignment
      USING "role_merge_backup" backup
      WHERE backup."kind" = 'assignment'
        AND assignment."role_id" = backup."role_id"
        AND assignment."company_user_id" = (backup."payload"->>'company_user_id')::int`);
    await queryRunner.query(`
      INSERT INTO "company_user_roles"
        ("id", "company_user_id", "role_id", "scope_type", "scope_ids", "valid_from", "valid_to",
         "assigned_by_user_id", "reason", "created_at")
      SELECT (p->>'id')::int, (p->>'company_user_id')::int, (p->>'role_id')::int, p->>'scope_type',
        CASE WHEN p->'scope_ids' = 'null'::jsonb THEN NULL
             ELSE ARRAY(SELECT jsonb_array_elements_text(p->'scope_ids')::int) END,
        (p->>'valid_from')::date, (p->>'valid_to')::date,
        (p->>'assigned_by_user_id')::int, p->>'reason', (p->>'created_at')::timestamp
      FROM (
        SELECT "payload" AS p FROM "role_merge_backup" WHERE "kind" IN ('assignment', 'target-before')
      ) rows
      ON CONFLICT DO NOTHING`);

    await queryRunner.query(`
      DELETE FROM "permission_role" grant_row
      USING "role_merge_backup" backup
      WHERE backup."kind" = 'permission'
        AND grant_row."rolesId" = backup."role_id" AND grant_row."permissionsId" = backup."row_id"`);

    await queryRunner.query(`
      DELETE FROM "roles" WHERE "id" IN (SELECT "role_id" FROM "role_merge_backup" WHERE "kind" = 'created')`);

    await queryRunner.query(`
      UPDATE "roles" role SET "name" = backup."old_name", "display_name" = backup."old_display_name",
        "description" = backup."old_description"
      FROM "role_merge_backup" backup
      WHERE backup."kind" IN ('rename', 'deprecated') AND role."id" = backup."role_id"`);

    await queryRunner.query(`DROP TABLE "role_merge_backup"`);
  }
}
