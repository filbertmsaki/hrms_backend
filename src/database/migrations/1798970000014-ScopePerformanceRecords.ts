import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'kpi_evaluations:read-confidential',
    displayName: 'Read confidential appraisal notes',
    description: 'Read restricted HR notes within the assigned employee scope.',
  },
  {
    name: 'kpi_reports:export',
    displayName: 'Export KPI reports',
    description:
      'Export KPI and appraisal reports within the assigned employee scope.',
  },
  {
    name: 'kpi_reports:export-own',
    displayName: 'Export own KPI reports',
    description: 'Export the employee’s own KPI report.',
  },
];
const hrGrants = ['kpi_evaluations:read-confidential', 'kpi_reports:export'];
const grants = {
  COMPANY_ADMIN: hrGrants,
  HR_MANAGER: hrGrants,
  EMPLOYEE: ['kpi_reports:export-own'],
};

export class ScopePerformanceRecords1798970000014 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await ensurePermissions(runner, permissions);
    await grantPermissionsToSystemRoles(runner, grants);
  }

  async down(runner: QueryRunner) {
    await revokePermissionsFromSystemRoles(runner, grants);
    await removePermissions(
      runner,
      permissions.map(({ name }) => name),
    );
  }
}
