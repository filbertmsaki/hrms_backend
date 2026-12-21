import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const name = 'leave_reports:export';
const grants = {
  HR_MANAGER: [name],
  LEAVE_ADMIN: [name],
  COMPANY_ADMIN: [name],
};

export class GrantLeaveReportExport1798970000010 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await ensurePermissions(runner, [
      {
        name,
        displayName: 'Export Leave Reports',
        description: 'Export scoped leave registers and reports',
      },
    ]);
    await grantPermissionsToSystemRoles(runner, grants);
  }

  async down(runner: QueryRunner) {
    await revokePermissionsFromSystemRoles(runner, grants);
    await removePermissions(runner, [name]);
  }
}
