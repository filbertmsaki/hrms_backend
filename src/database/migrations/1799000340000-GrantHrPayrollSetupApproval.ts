import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permission = {
  name: 'payroll:setup-approve',
  displayName: 'Approve payroll setup changes',
  description:
    'Approve payroll setup changes across the company, including changes you prepared or submitted',
};

export class GrantHrPayrollSetupApproval1799000340000 implements MigrationInterface {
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
