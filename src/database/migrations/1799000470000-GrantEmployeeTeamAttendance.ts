import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permission = 'team_attendance:read';
const grants = { EMPLOYEE: [permission] };

export class GrantEmployeeTeamAttendance1799000470000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await ensurePermissions(runner, [
      {
        name: permission,
        displayName: 'Read team attendance',
        description:
          'View attendance for the employee’s department or the assigned attendance administration scope',
      },
    ]);
    await grantPermissionsToSystemRoles(runner, grants);
  }

  async down(runner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(runner, grants);
  }
}
