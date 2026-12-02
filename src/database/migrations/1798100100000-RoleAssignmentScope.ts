import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md): a role
 * assignment carries its own reach and validity window.
 *
 * Every column is nullable and starts empty, so existing access is unchanged:
 * a null scope_type keeps the role's built-in `data_scope:*` permission and a
 * null scope_ids keeps the membership's branch/department access rows.
 */
export class RoleAssignmentScope1798100100000 implements MigrationInterface {
  name = 'RoleAssignmentScope1798100100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "company_user_roles"
        ADD "scope_type" character varying(20),
        ADD "scope_ids" integer array,
        ADD "valid_from" date,
        ADD "valid_to" date,
        ADD "assigned_by_user_id" integer,
        ADD "reason" text
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "company_user_roles"
        DROP COLUMN "reason",
        DROP COLUMN "assigned_by_user_id",
        DROP COLUMN "valid_to",
        DROP COLUMN "valid_from",
        DROP COLUMN "scope_ids",
        DROP COLUMN "scope_type"
    `);
  }
}
