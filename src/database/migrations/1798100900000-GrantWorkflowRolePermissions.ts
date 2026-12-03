import { MigrationInterface, QueryRunner } from 'typeorm';
import { ensurePermissions } from '../migration-helpers/role-permission-grants';

const GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: ['overtime_requests:hr-review'],
  HR_ADMIN: [
    'overtime_requests:hr-review',
    'branches:create',
    'branches:update',
    'departments:create',
    'departments:update',
    'positions:create',
    'positions:update',
    'positions:assign-department',
    'employee_movements:read',
    'employee_movements:create',
    'employee_movements:submit',
    'employee_movements:cancel',
    'employee_movements:apply',
    'employee_movements:generate-letter',
    'employee_movements:retry',
    'probation_cases:read',
    'probation_cases:create',
    'probation_cases:update',
    'probation_objectives:create',
    'probation_letters:generate',
    'probation_policies:read',
    'probation_policies:create',
    'probation_policies:update',
    'probation_reviews:hr-decision',
    'offboarding_requests:finalize',
    'offboarding_access:read',
    'offboarding_access:retry',
    'offboarding_assets:verify',
    'offboarding_settlements:verify',
    'offboarding_letters:read',
  ],
  HR_OFFICER: ['overtime_requests:hr-review'],
  TIME_OFFICER: [
    'positions:read',
    'attendance_mobile_punches:read',
    'shifts:create',
    'shifts:update',
    'timetables:create',
    'timetables:update',
    'timetable_days:read',
    'timetable_days:create',
    'timetable_days:update',
    'timetable_shift_rules:read',
    'timetable_shift_rules:create',
    'timetable_shift_rules:update',
  ],
  PAYROLL_APPROVER: ['payroll:final-settlements-approve'],
};

export class GrantWorkflowRolePermissions1798100900000 implements MigrationInterface {
  name = 'GrantWorkflowRolePermissions1798100900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, [
      {
        name: 'overtime_requests:hr-review',
        displayName: 'Review overtime requests',
        description:
          'Allow reviewing overtime requests after the manager decision',
      },
      {
        name: 'payroll:final-settlements-approve',
        displayName: 'Approve payroll final settlements',
        description: 'Allow reviewing and deciding submitted final settlements',
      },
    ]);
    // Retain the actual inserted grants for audit and rollback.
    await queryRunner.query(`
      CREATE TABLE "workflow_role_grants_1798100900000" (
        "role_id" integer NOT NULL REFERENCES "roles" ("id") ON DELETE CASCADE,
        "permission_id" integer NOT NULL REFERENCES "permissions" ("id") ON DELETE CASCADE,
        PRIMARY KEY ("role_id", "permission_id")
      )
    `);
    for (const [roleName, permissions] of Object.entries(GRANTS)) {
      await queryRunner.query(
        `WITH added AS (
           INSERT INTO "permission_role" ("rolesId", "permissionsId")
           SELECT role.id, permission.id
           FROM "roles" role
           JOIN "permissions" permission ON permission.name = ANY($2::varchar[])
           WHERE role.name = $1
             AND role.company_id IS NOT NULL
             AND role.is_system_generated = true
           ON CONFLICT DO NOTHING
           RETURNING "rolesId", "permissionsId"
         )
         INSERT INTO "workflow_role_grants_1798100900000" ("role_id", "permission_id")
         SELECT "rolesId", "permissionsId" FROM added`,
        [roleName, permissions],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "permission_role" grant_row
      USING "workflow_role_grants_1798100900000" added
      WHERE grant_row."rolesId" = added.role_id
        AND grant_row."permissionsId" = added.permission_id
    `);
    await queryRunner.query('DROP TABLE "workflow_role_grants_1798100900000"');
  }
}
