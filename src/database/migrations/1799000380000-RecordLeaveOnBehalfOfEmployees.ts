import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const PERMISSION = {
  name: 'leave_requests:hr_record',
  displayName: 'Record leave on behalf of employees',
  description:
    'Record, activate, edit and cancel leave for employees without the approval workflow, including past dates, balance overrides (reason required) and dates with clock-ins. Every change is audited.',
};

// The roles that already hold leave_requests:override, plus HR officers.
const GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: [PERMISSION.name],
  HR_ADMIN: [PERMISSION.name],
  HR_OFFICER: [PERMISSION.name],
  TIME_OFFICER: [PERMISSION.name],
};

export class RecordLeaveOnBehalfOfEmployees1799000380000 implements MigrationInterface {
  name = 'RecordLeaveOnBehalfOfEmployees1799000380000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE leave_requests
        ADD COLUMN entry_mode varchar(20) NOT NULL DEFAULT 'employee',
        ADD COLUMN activated_at timestamptz,
        ADD COLUMN activated_by_company_user_id integer,
        ADD COLUMN balance_override_reason text,
        ADD COLUMN balance_override_at timestamptz,
        ADD COLUMN balance_override_by_company_user_id integer,
        ADD COLUMN clock_in_conflicts_confirmed_at timestamptz
    `);
    await ensurePermissions(queryRunner, [PERMISSION]);
    await grantPermissionsToSystemRoles(queryRunner, GRANTS);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, GRANTS);
    await removePermissions(queryRunner, [PERMISSION.name]);
    await queryRunner.query(`
      ALTER TABLE leave_requests
        DROP COLUMN clock_in_conflicts_confirmed_at,
        DROP COLUMN balance_override_by_company_user_id,
        DROP COLUMN balance_override_at,
        DROP COLUMN balance_override_reason,
        DROP COLUMN activated_by_company_user_id,
        DROP COLUMN activated_at,
        DROP COLUMN entry_mode
    `);
  }
}
