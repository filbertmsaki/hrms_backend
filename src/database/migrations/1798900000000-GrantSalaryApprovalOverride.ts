import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permission = {
  name: 'employee_movements:salary-approval-override',
  displayName: 'Override salary adjustment approval',
  description:
    'Complete all remaining salary adjustment approvals, including requests submitted for another employee',
};

export class GrantSalaryApprovalOverride1798900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, [permission]);
    await grantPermissionsToSystemRoles(queryRunner, {
      HR_ADMIN: [permission.name],
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(queryRunner, [permission.name]);
  }
}
