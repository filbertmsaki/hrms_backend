import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  grantPermissionsToSystemRoles,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md):
 * - Split payroll preparation from approval: new PAYROLL_OFFICER and
 *   PAYROLL_APPROVER system roles in every company.
 * - Existing FINANCE holders also receive PAYROLL_OFFICER. Nobody receives
 *   PAYROLL_APPROVER automatically; HR/Finance name approvers (decision D2).
 * - COMPANY_ADMIN and FINANCE lose the approval side of payroll/staff loans.
 * - HR_MANAGER loses role-permission administration; HR_OFFICER loses
 *   leave policy overrides.
 * - Grants three permissions the code checks but no role held.
 *
 * Lists are frozen copies of company-role-catalog.ts on 2026-12-02.
 */

const SELF_SERVICE = [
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
];

const PAYROLL_READ = [
  'payroll:config-read',
  'payroll:inputs-read',
  'payroll:periods-read',
  'payroll:profiles-read',
  'payroll:runs-read',
  'payroll:payslips-read',
  'payroll:reports',
  'employee_finance:accounts-read',
  'employee_finance:applications-read',
  'employee_finance:products-read',
  'employee_finance:reports',
];

const PAYROLL_PREPARE = [
  'payroll:config',
  'payroll:inputs',
  'payroll:periods',
  'payroll:profiles',
  'payroll:runs',
  'payroll:runs-process',
  'payroll:runs-cancel',
  'payroll:recoveries-manage',
  'payroll:payslips',
  'payroll:banking',
  'payroll:accounting',
  'payroll:final-settlements',
  'employee_finance:products',
  'employee_finance:adjustments',
  'employee_finance:disbursements',
  'employee_finance:payroll',
  'employee_finance:reconciliation',
  'employee_finance:repayments',
  'employee_finance:settlements',
];

const PAYROLL_APPROVE = [
  'payroll:inputs-approve',
  'payroll:runs-approve',
  'payroll:runs-lock',
  'payroll:runs-close',
  'payroll:runs-reverse',
  'payroll:payments-confirm',
  'payroll:recoveries-approve',
  'payroll:statutory-approve',
  'payroll:salary-approve',
  'employee_finance:applications-finance-approve',
  'employee_finance:adjustments-approve',
  'employee_finance:disbursements-approve',
  'employee_finance:repayments-approve',
  'employee_finance:settlements-approve',
];

const COMMON = [
  'company_dashboard:read',
  'data_scope:company',
  ...SELF_SERVICE,
];

const NEW_ROLES = [
  {
    name: 'PAYROLL_OFFICER',
    displayName: 'Payroll Officer',
    description:
      'Prepares payroll: salary structures, inputs, runs, payslips, bank files and staff loan transactions. Cannot approve, lock or release payroll.',
    permissions: [
      ...COMMON,
      ...PAYROLL_READ,
      ...PAYROLL_PREPARE,
      'employee_salary:read',
      'employee_salary:assign',
      'leave_rollover:read',
      'leave_encashment:finance_confirm',
    ],
  },
  {
    name: 'PAYROLL_APPROVER',
    displayName: 'Payroll Approver',
    description:
      'Reviews and approves payroll runs, salaries, bank payments and staff loan transactions. Cannot prepare or edit payroll data.',
    permissions: [
      ...COMMON,
      ...PAYROLL_READ,
      ...PAYROLL_APPROVE,
      'employee_salary:read',
    ],
  },
];

const REVOKE: Record<string, string[]> = {
  COMPANY_ADMIN: PAYROLL_APPROVE,
  // FINANCE never held these two; excluding them keeps down() exact.
  FINANCE: PAYROLL_APPROVE.filter(
    (name) =>
      name !== 'payroll:salary-approve' &&
      name !== 'employee_finance:adjustments-approve',
  ),
  HR_MANAGER: ['roles:assign-permission', 'roles:revoke-permission'],
  HR_OFFICER: ['leave_requests:override'],
};

const GRANT: Record<string, string[]> = {
  COMPANY_ADMIN: [
    'attendance_processing:update',
    'kpi_definitions:create',
    'custom_reports:manage',
  ],
  HR_MANAGER: [
    'attendance_processing:update',
    'kpi_definitions:create',
    'custom_reports:manage',
  ],
  ATTENDANCE_ADMIN: ['attendance_processing:update'],
};

const FINANCE_LEGACY = {
  displayName: 'Finance (legacy)',
  description:
    'Deprecated: replaced by Payroll Officer and Payroll Approver. Prepares payroll and staff loan transactions; cannot approve them.',
};
const FINANCE_ORIGINAL = {
  displayName: 'Finance',
  description:
    'Processes payroll, staff loan deductions and repayments, and salary payment reports.',
};

export class SplitPayrollPreparationAndApproval1798100000000 implements MigrationInterface {
  name = 'SplitPayrollPreparationAndApproval1798100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const role of NEW_ROLES) {
      await queryRunner.query(
        `INSERT INTO "roles" ("name", "display_name", "description", "company_id", "is_system_generated")
         SELECT $1::varchar, $2::varchar, $3::text, company."id", true
         FROM "companies" company
         WHERE NOT EXISTS (
           SELECT 1 FROM "roles" existing
           WHERE existing."company_id" = company."id" AND existing."name" = $1::varchar
         )`,
        [role.name, role.displayName, role.description],
      );
    }
    await grantPermissionsToSystemRoles(
      queryRunner,
      Object.fromEntries(
        NEW_ROLES.map((role) => [role.name, role.permissions]),
      ),
    );

    // FINANCE holders keep preparing payroll under the new role.
    await queryRunner.query(
      `INSERT INTO "company_user_roles" ("company_user_id", "role_id")
       SELECT assignment."company_user_id", officer."id"
       FROM "company_user_roles" assignment
       JOIN "roles" finance ON finance."id" = assignment."role_id"
         AND finance."name" = 'FINANCE' AND finance."is_system_generated" = true
       JOIN "roles" officer ON officer."company_id" = finance."company_id"
         AND officer."name" = 'PAYROLL_OFFICER' AND officer."is_system_generated" = true
       ON CONFLICT DO NOTHING`,
    );

    await revokePermissionsFromSystemRoles(queryRunner, REVOKE);
    await grantPermissionsToSystemRoles(queryRunner, GRANT);

    await queryRunner.query(
      `UPDATE "roles" SET "display_name" = $1, "description" = $2
       WHERE "name" = 'FINANCE' AND "company_id" IS NOT NULL AND "is_system_generated" = true`,
      [FINANCE_LEGACY.displayName, FINANCE_LEGACY.description],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "roles" SET "display_name" = $1, "description" = $2
       WHERE "name" = 'FINANCE' AND "company_id" IS NOT NULL AND "is_system_generated" = true`,
      [FINANCE_ORIGINAL.displayName, FINANCE_ORIGINAL.description],
    );
    await revokePermissionsFromSystemRoles(queryRunner, GRANT);
    await grantPermissionsToSystemRoles(queryRunner, REVOKE);
    // Role rows cascade to permission_role and company_user_roles.
    await queryRunner.query(
      `DELETE FROM "roles"
       WHERE "name" = ANY($1::varchar[]) AND "company_id" IS NOT NULL AND "is_system_generated" = true`,
      [NEW_ROLES.map((role) => role.name)],
    );
  }
}
