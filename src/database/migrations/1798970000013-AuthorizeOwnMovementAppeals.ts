import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permission = 'employee_movements:appeal-own';
const grants = { EMPLOYEE: [permission] };

export class AuthorizeOwnMovementAppeals1798970000013 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await ensurePermissions(runner, [
      {
        name: permission,
        displayName: 'Appeal Own Employment Movement',
        description:
          'Submit an appeal on an eligible movement on your own employee record',
      },
    ]);
    await grantPermissionsToSystemRoles(runner, grants);
  }

  async down(runner: QueryRunner) {
    await revokePermissionsFromSystemRoles(runner, grants);
    await removePermissions(runner, [permission]);
  }
}
