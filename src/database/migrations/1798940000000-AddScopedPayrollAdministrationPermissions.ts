import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'company_users:manage-salary-approvers',
    displayName: 'Manage salary approver assignments',
    description:
      'Grant or revoke starting salary approval in the active company',
  },
  {
    name: 'payroll:runs-export',
    displayName: 'Download payroll run reports',
    description: 'Download company-wide payroll run workbooks',
  },
];

export class AddScopedPayrollAdministrationPermissions1798940000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "company_user_permissions"
        ADD COLUMN "scope_type" varchar(20),
        ADD COLUMN "scope_ids" integer[],
        ADD COLUMN "valid_from" date,
        ADD COLUMN "valid_to" date,
        ADD COLUMN "assigned_by_user_id" integer,
        ADD COLUMN "reason" text,
        ADD CONSTRAINT "CHK_direct_permission_scope"
          CHECK ("scope_type" IN ('self', 'team', 'department', 'branch', 'company')),
        ADD CONSTRAINT "CHK_direct_permission_dates"
          CHECK ("valid_from" IS NULL OR "valid_to" IS NULL OR "valid_from" <= "valid_to")
    `);
    await ensurePermissions(queryRunner, permissions);
    await grantPermissionsToSystemRoles(queryRunner, {
      COMPANY_ADMIN: ['company_users:manage-salary-approvers'],
      PAYROLL_OFFICER: ['payroll:runs-export'],
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(
      queryRunner,
      permissions.map(({ name }) => name),
    );
    await queryRunner.query(`
      ALTER TABLE "company_user_permissions"
        DROP CONSTRAINT "CHK_direct_permission_dates",
        DROP CONSTRAINT "CHK_direct_permission_scope",
        DROP COLUMN "reason",
        DROP COLUMN "assigned_by_user_id",
        DROP COLUMN "valid_to",
        DROP COLUMN "valid_from",
        DROP COLUMN "scope_ids",
        DROP COLUMN "scope_type"
    `);
  }
}
