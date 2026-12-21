import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'leave_requests:read-draft',
    displayName: 'View Employee Leave Drafts',
    description: 'Read employee leave drafts within the assigned scope',
  },
  {
    name: 'leave_requests:read-clinical',
    displayName: 'View Clinical Leave Evidence',
    description:
      'Read sensitive medical details and certificates within the assigned scope',
  },
  {
    name: 'leave_requests:record-return',
    displayName: 'Record Return from Leave',
    description:
      'Record expected and actual return dates with supporting evidence',
  },
  {
    name: 'leave_requests:reassign',
    displayName: 'Reassign Leave Approvals',
    description: 'Reassign an active leave approval within the assigned scope',
  },
];
const all = permissions.map(({ name }) => name);
const grants = {
  COMPANY_ADMIN: all.filter((name) => name !== 'leave_requests:read-clinical'),
  HR_MANAGER: all,
  LEAVE_ADMIN: [
    'leave_requests:read-draft',
    'leave_requests:record-return',
    'leave_requests:reassign',
  ],
};

export class AddLeaveExecutionTracking1798970000006 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE leave_requests
      ADD COLUMN expected_return_date date,
      ADD COLUMN actual_return_date date,
      ADD COLUMN return_confirmation_reference text`);
    await runner.query(`CREATE INDEX "IDX_leave_requests_expected_return"
      ON leave_requests(company_id, expected_return_date)
      WHERE expected_return_date IS NOT NULL AND actual_return_date IS NULL`);
    await ensurePermissions(runner, permissions);
    await grantPermissionsToSystemRoles(runner, grants);
  }

  async down(runner: QueryRunner) {
    await revokePermissionsFromSystemRoles(runner, grants);
    await removePermissions(runner, all);
    await runner.query('DROP INDEX "IDX_leave_requests_expected_return"');
    await runner.query(`ALTER TABLE leave_requests DROP COLUMN return_confirmation_reference,
      DROP COLUMN actual_return_date, DROP COLUMN expected_return_date`);
  }
}
