import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permission = 'employee_assignments:correct-record';
const grants = { COMPANY_ADMIN: [permission], HR_MANAGER: [permission] };

export class ScopeAssignmentCorrections1798970000011 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await ensurePermissions(runner, [
      {
        name: permission,
        displayName: 'Correct Employee Assignment Records',
        description:
          'Correct current or historic assignment records with an auditable reason',
      },
    ]);
    await grantPermissionsToSystemRoles(runner, grants);
  }

  async down(runner: QueryRunner) {
    await revokePermissionsFromSystemRoles(runner, grants);
    await removePermissions(runner, [permission]);
  }
}
