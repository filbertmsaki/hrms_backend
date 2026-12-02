import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md): adds the
 * `access_review:read` permission (who-can-access report and segregation of
 * duties review) and a DATA_PROTECTION_OFFICER system role in every company.
 * Lists are frozen copies of permission-catalog.ts / company-role-catalog.ts
 * on 2026-12-02.
 */

const ACCESS_REVIEW = {
  name: 'access_review:read',
  displayName: 'Review access',
  description:
    'See who can perform an action on an employee and through which role, and list role combinations that break segregation of duties',
};

const DPO = {
  name: 'DATA_PROTECTION_OFFICER',
  displayName: 'Data Protection Officer',
  description:
    'Reviews access to personal and sensitive data, identity and security audit trails, and location privacy. No HR or payroll transactions.',
  permissions: [
    'company_dashboard:read',
    'data_scope:company',
    'company_data:read',
    'users:update',
    'employees:read',
    'notifications:read',
    'notifications:update',
    'notifications:delete',
    'holidays:read',
    'attendance_holiday_groups:read',
    'attendance_holidays:read',
    'attendance_policies:read',
    'leave_types:read',
    'leave_requests:read',
    'leave_requests:create',
    'leave_requests:cancel',
    'leave_balances:read',
    'leave_balances:read-own',
    'attendance_summaries:read',
    'attendance_mobile_punches:create',
    'shift_change_requests:read',
    'shift_change_requests:create',
    'onboarding_requests:read',
    'employment_contracts:self',
    'onboarding_requests:update',
    'onboarding_tasks:read',
    'onboarding_tasks:complete',
    'onboarding_documents:read',
    'onboarding_documents:create',
    'offboarding_workflows:read',
    'offboarding_requests:read',
    'offboarding_requests:create',
    'offboarding_requests:update',
    'offboarding_requests:submit',
    'offboarding_requests:cancel',
    'work_activities:self-service-read',
    'work_activities:self-service-update',
    'field_visits:self-service-read',
    'field_visits:self-service-update',
    'employee_finance:applications-self',
    'payroll:payslips-self',
    'branches:read',
    'departments:read',
    'positions:read',
    'employee_grades:read',
    'cost_centers:read',
    'employee_assignments:read',
    'employee_numbering:read',
    'users:read',
    'roles:read',
    'permissions:read',
    'access_review:read',
    'security_events:read',
    'identity_audit:read',
    'analytics:audit-read',
    'analytics:sensitive',
    'location_privacy:manage',
  ],
};

const REVIEWERS = {
  COMPANY_ADMIN: [ACCESS_REVIEW.name],
  SYSTEM_ADMIN: [ACCESS_REVIEW.name],
  AUDITOR: [ACCESS_REVIEW.name],
};

export class AddDataProtectionOfficerRole1798100300000 implements MigrationInterface {
  name = 'AddDataProtectionOfficerRole1798100300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, [ACCESS_REVIEW]);
    await queryRunner.query(
      `INSERT INTO "roles" ("name", "display_name", "description", "company_id", "is_system_generated")
       SELECT $1::varchar, $2::varchar, $3::text, company."id", true
       FROM "companies" company
       WHERE NOT EXISTS (
         SELECT 1 FROM "roles" existing
         WHERE existing."company_id" = company."id" AND existing."name" = $1::varchar
       )`,
      [DPO.name, DPO.displayName, DPO.description],
    );
    await grantPermissionsToSystemRoles(queryRunner, {
      [DPO.name]: DPO.permissions,
      ...REVIEWERS,
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, REVIEWERS);
    await queryRunner.query(
      `DELETE FROM "roles"
       WHERE "name" = $1 AND "company_id" IS NOT NULL AND "is_system_generated" = true`,
      [DPO.name],
    );
    await removePermissions(queryRunner, [ACCESS_REVIEW.name]);
  }
}
