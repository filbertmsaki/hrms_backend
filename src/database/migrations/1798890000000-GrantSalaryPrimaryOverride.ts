import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permission = {
  name: 'employee_movements:salary-primary-override',
  displayName: 'Override primary salary adjustment approval',
  description:
    'Allow an authorized HR reviewer to complete primary approval on a pending salary adjustment',
};

export class GrantSalaryPrimaryOverride1798890000000 implements MigrationInterface {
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
