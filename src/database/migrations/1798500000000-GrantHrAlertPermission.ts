import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';
const permissions = [
  {
    name: 'hr_notifications:receive',
    displayName: 'Receive HR team alerts',
    description:
      'Receive company-wide HR onboarding, offboarding and HR event alerts through assigned roles',
  },
];
const grants = {
  HR_ADMIN: ['hr_notifications:receive'],
  HR_OFFICER: ['hr_notifications:receive'],
};
export class GrantHrAlertPermission1798500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, permissions);
    await grantPermissionsToSystemRoles(queryRunner, grants);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(
      queryRunner,
      permissions.map((permission) => permission.name),
    );
  }
}
