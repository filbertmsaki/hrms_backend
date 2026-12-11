import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const report = 'engagement:reward-export';
const grants = { PAYROLL_APPROVER: [report] };

export class GrantRewardReportExport1798970000020 implements MigrationInterface {
  async up(db: QueryRunner) {
    await ensurePermissions(db, [
      {
        name: report,
        displayName: 'Export reward payroll reconciliation',
        description:
          'Export reward allocations and confirmed payroll recovery data within the authorized finance scope.',
      },
    ]);
    await grantPermissionsToSystemRoles(db, grants);
  }

  async down(db: QueryRunner) {
    await revokePermissionsFromSystemRoles(db, grants);
    await removePermissions(db, [report]);
  }
}
