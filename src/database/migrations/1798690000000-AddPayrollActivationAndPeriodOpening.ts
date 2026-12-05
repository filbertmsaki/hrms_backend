import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

/**
 * Payroll → Activation (phase 3): the `payroll:activate` permission, and the
 * period columns recorded when a payroll period is opened. `version` lets
 * opening a period use the same optimistic lock as the rest of payroll.
 */

// Frozen copy of the catalog entry at the time this migration was written.
const permissions = [
  {
    name: 'payroll:activate',
    displayName: 'Activate payroll',
    description:
      'Allow validating and activating employee payroll enrollments and opening payroll periods',
  },
];

const GRANTS: Record<string, string[]> = {
  PAYROLL_APPROVER: ['payroll:activate'],
  HR_ADMIN: ['payroll:activate'],
};

export class AddPayrollActivationAndPeriodOpening1798690000000 implements MigrationInterface {
  name = 'AddPayrollActivationAndPeriodOpening1798690000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "opened_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "opened_by_company_user_id" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "readiness_snapshot" jsonb`,
    );
    // Existing rows start at version 1; the entity's VersionColumn has no
    // default, so the default is dropped once the rows are filled.
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "version" integer NOT NULL DEFAULT 1`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ALTER COLUMN "version" DROP DEFAULT`,
    );

    await ensurePermissions(queryRunner, permissions);
    await grantPermissionsToSystemRoles(queryRunner, GRANTS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, GRANTS);
    await removePermissions(
      queryRunner,
      permissions.map((permission) => permission.name),
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "version"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "readiness_snapshot"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "opened_by_company_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "opened_at"`,
    );
  }
}
