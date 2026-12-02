import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md): reach is no longer a
 * permission granted to a role. Each role gets `default_scope_type`, filled
 * from the widest `data_scope:*` permission it held, and those role grants are
 * removed. The `data_scope:*` permission rows stay: direct member grants still
 * use them and the access layer derives them as labels from the role default.
 * Scope order frozen on 2026-12-02 (self < team < department < branch < company).
 */
const SCOPE_ORDER = ['self', 'team', 'department', 'branch', 'company'];

export class AddRoleDefaultScope1798100600000 implements MigrationInterface {
  name = 'AddRoleDefaultScope1798100600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "roles" ADD COLUMN IF NOT EXISTS "default_scope_type" varchar(20) NULL`,
    );

    const rankCases = SCOPE_ORDER.map(
      (scope, index) => `WHEN 'data_scope:${scope}' THEN ${index}`,
    ).join(' ');
    await queryRunner.query(
      `
        UPDATE "roles" r
        SET "default_scope_type" = widest.scope
        FROM (
          SELECT DISTINCT ON (pr."rolesId")
            pr."rolesId" AS role_id,
            substring(p."name" FROM ${'data_scope:'.length + 1}) AS scope
          FROM "permission_role" pr
          JOIN "permissions" p ON p."id" = pr."permissionsId"
          WHERE p."name" = ANY($1)
          ORDER BY pr."rolesId", CASE p."name" ${rankCases} END DESC
        ) widest
        WHERE r."id" = widest.role_id
          AND r."company_id" IS NOT NULL
      `,
      [SCOPE_ORDER.map((scope) => `data_scope:${scope}`)],
    );

    await queryRunner.query(
      `
        DELETE FROM "permission_role" pr
        USING "permissions" p, "roles" r
        WHERE p."id" = pr."permissionsId"
          AND r."id" = pr."rolesId"
          AND r."company_id" IS NOT NULL
          AND p."name" LIKE 'data_scope:%'
      `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
        INSERT INTO "permission_role" ("rolesId", "permissionsId")
        SELECT r."id", p."id"
        FROM "roles" r
        JOIN "permissions" p ON p."name" = 'data_scope:' || r."default_scope_type"
        WHERE r."default_scope_type" IS NOT NULL
          AND r."company_id" IS NOT NULL
        ON CONFLICT DO NOTHING
      `,
    );
    await queryRunner.query(
      `ALTER TABLE "roles" DROP COLUMN IF EXISTS "default_scope_type"`,
    );
  }
}
