import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  grantPermissionsToSystemRoles,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md): the admin workspace
 * is now chosen by the `company_dashboard:read` permission only (the frontend
 * no longer guesses from role names containing "admin" or "hr"). These roles
 * used the admin workspace through that guess, so they get the permission
 * explicitly to keep today's behaviour.
 */
const GRANTS = {
  HR_OFFICER: ['company_dashboard:read'],
  TIME_OFFICER: ['company_dashboard:read'],
  SYSTEM_ADMIN: ['company_dashboard:read'],
};

export class GrantCompanyDashboardToOperationalRoles1798100800000 implements MigrationInterface {
  name = 'GrantCompanyDashboardToOperationalRoles1798100800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await grantPermissionsToSystemRoles(queryRunner, GRANTS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, GRANTS);
  }
}
