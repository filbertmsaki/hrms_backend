import { PermissionScope } from './enums/permission-scope.enum';
import { FAMILY_CONTACT_PERMISSION_DEFINITIONS } from '../hr/employees/family-contact-permissions';
import { EMPLOYEE_SENSITIVE_PERMISSIONS } from '../hr/employees/employee-sensitive-permissions';

type PermissionSeed = {
  name: string;
  displayName: string;
  description: string;
};

const PLATFORM_PERMISSION_NAMES = new Set<string>([
  'organizations:manage-access',
  'company_administrators:create',
  'companies:create',
  'companies:update',
  'companies:delete',
  'permissions:create',
  'permissions:update',
  'permissions:delete',
]);

const SHARED_PERMISSION_NAMES = new Set<string>([
  'companies:read',
  'roles:read',
  'roles:create',
  'roles:update',
  'roles:delete',
  'roles:assign-permission',
  'roles:revoke-permission',
  'permissions:read',
  'security_events:read',
  'notifications:delivery-logs-read',
  'notifications:mail-logs-read',
  'notifications:mail-logs-retry',
  'notifications:settings-read',
  'notifications:settings-update',
  'sms:settings-read',
  'sms:settings-update',
  'sms:logs-read',
  'sms:logs-retry',
  'sms:test',
]);

const COMPANY_PERMISSION_NAMES = new Set<string>([
  'reports:read',
  'employee_reports:read',
  'attendance_reports:read',
  'leave_reports:read',
  'field_reports:read',
  'activity_reports:read',
  'payroll_reports:read',
  'loan_reports:read',
  'reports:export',
  'custom_reports:create',
  'custom_reports:manage',
  'scheduled_reports:read',
  'scheduled_reports:create',
  'scheduled_reports:update',
  'scheduled_reports:delete',
  'scheduled_reports:run',
  'scheduled_reports:manage_smtp',
  'scheduled_reports:test_smtp',
  'scheduled_reports:view_history',
  'scheduled_reports:download',
]);

export function resolvePermissionScope(name: string): PermissionScope {
  if (PLATFORM_PERMISSION_NAMES.has(name)) {
    return PermissionScope.PLATFORM;
  }

  if (COMPANY_PERMISSION_NAMES.has(name)) {
    return PermissionScope.COMPANY;
  }

  if (SHARED_PERMISSION_NAMES.has(name)) {
    return PermissionScope.SHARED;
  }

  return PermissionScope.COMPANY;
}

export const PERMISSION_SEEDS: PermissionSeed[] = [
  {
    name: 'organizations:manage-access',
    displayName: 'Manage organization access',
    description:
      'Appoint organization administrators and inspect organization access.',
  },
  {
    name: 'company_users:manage-salary-approvers',
    displayName: 'Manage salary approver assignments',
    description:
      'Grant or revoke starting salary approval in the active company',
  },
  {
    name: 'payroll:runs-export',
    displayName: 'Download payroll run reports',
    description: 'Download company-wide payroll run workbooks',
  },
  ...FAMILY_CONTACT_PERMISSION_DEFINITIONS,
  // Installation-managed KPI and performance definitions. Grants are assigned separately.
  {
    name: 'kpi_applicability_rules:create',
    displayName: 'Create KPI applicability rules',
    description: 'Allow creating KPI applicability rules',
  },
  {
    name: 'kpi_applicability_rules:read',
    displayName: 'Read KPI applicability rules',
    description: 'Allow viewing KPI applicability rules and matching logic',
  },
  {
    name: 'kpi_definitions:create',
    displayName: 'Create KPI definitions',
    description: 'Allow creating KPI definitions',
  },
  {
    name: 'kpi_definitions:read',
    displayName: 'Read KPI definitions',
    description: 'Allow viewing KPI definitions and versions',
  },
  {
    name: 'kpi_definitions:update',
    displayName: 'Update KPI definitions',
    description: 'Allow creating new KPI definition versions',
  },
  {
    name: 'kpi_templates:create',
    displayName: 'Create KPI templates',
    description: 'Allow creating KPI templates',
  },
  {
    name: 'kpi_templates:read',
    displayName: 'Read KPI templates',
    description: 'Allow viewing KPI templates',
  },
  {
    name: 'manager:read',
    displayName: 'View managed team',
    description: 'Allow access to manager functions within authorized scope',
  },
  {
    name: 'kpi_assignments:read',
    displayName: 'View KPI assignments',
    description: 'View KPI assignments within authorized employee scope',
  },
  {
    name: 'kpi_assignments:create',
    displayName: 'Assign KPIs',
    description: 'Assign published KPIs to authorized employees or subjects',
  },
  {
    name: 'kpi_assignments:update',
    displayName: 'Manage KPI assignments',
    description: 'Manage existing KPI assignments within authorized scope',
  },
  {
    name: 'kpi_targets:revise',
    displayName: 'Revise KPI targets',
    description: 'Revise assigned KPI targets within authorized scope',
  },
  {
    name: 'kpi:administer',
    displayName: 'Administer KPI and performance',
    description:
      'Manage KPI periods, templates, scoring policies, evaluation templates and cycles company-wide',
  },
  {
    name: 'kpi:manage',
    displayName: 'Manage team KPIs',
    description:
      'Create KPI definitions and scorecards, review achievements and proposals within authorized scope',
  },
  {
    name: 'kpi:read',
    displayName: 'Read KPI and performance',
    description:
      'View KPI definitions, templates, scorecards, analytics and reports within authorized scope',
  },
  {
    name: 'kpi:self-service',
    displayName: 'Use personal KPIs',
    description:
      'View own KPIs and scorecards, submit achievements, propose KPIs and complete own evaluations',
  },
  {
    name: 'kpi_analytics:company-read',
    displayName: 'Read company KPI analytics',
    description:
      'View company-wide KPI comparisons, executive analytics and executive reports',
  },
  {
    name: 'kpi_definitions:read-all',
    displayName: 'Read all KPI definitions',
    description:
      'View every KPI definition, including drafts created by other users',
  },
  {
    name: 'kpi_evaluations:manager-review',
    displayName: 'Review evaluations as manager',
    description:
      'Complete or return the manager stage of performance evaluations for reporting employees',
  },
  {
    name: 'kpi_evaluations:hr-review',
    displayName: 'Review evaluations as HR',
    description:
      'Review, approve or return evaluations at the HR stage; eligible as assigned HR reviewer',
  },
  {
    name: 'kpi_evaluations:hr-override',
    displayName: 'Override assigned HR reviewer',
    description: 'Act on HR-stage evaluations assigned to another HR reviewer',
  },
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
  ...[
    ['engagement:configure', 'Configure engagement policies'],
    ['engagement:read', 'Read scoped engagement cases'],
    ['engagement:nominate', 'Submit engagement nominations'],
    ['engagement:review', 'Review engagement nominations'],
    ['engagement:approve', 'Approve recognition and awards'],
    ['engagement:publish', 'Publish recognition and awards'],
    ['engagement:finance', 'Approve reward budgets and cases'],
    ['engagement:schedule', 'Schedule approved payroll rewards'],
    ['engagement:export', 'Export engagement registers'],
    ['engagement:reward-export', 'Export reward payroll reconciliation'],
    ['engagement:own', 'Read personal and released engagement records'],
    ['training:configure', 'Configure training providers and program versions'],
    ['training:manage', 'Schedule training and assign scoped participants'],
    ['training:approve', 'Approve training and participant requests'],
    ['training:verify', 'Verify training attendance and assessment outcomes'],
    ['training:read-feedback', 'Read confidential training feedback'],
    ['training:certify', 'Manage training certificates'],
    ['training:export', 'Export scoped training and certification reports'],
    ['training:own', 'Use personal training and download own certificates'],
    ['training:budget', 'Manage training budget balances'],
  ].map(([name, displayName]) => ({
    name,
    displayName,
    description: `${displayName} in the active company.`,
  })),
  {
    name: 'forms_feedback:manage',
    displayName: 'Manage forms and feedback',
    description: 'Create and schedule company forms and view results',
  },
  // Company management
  {
    name: 'company_administrators:create',
    displayName: 'Create company administrator',
    description: 'Allow provisioning the first administrator for a company',
  },
  {
    name: 'company_dashboard:read',
    displayName: 'View company dashboard',
    description: 'Allow viewing the company dashboard',
  },
  {
    name: 'company_users:manage',
    displayName: 'Manage company users',
    description: 'Allow managing users within a company',
  },
  {
    name: 'company_accounts:create',
    displayName: 'Create company user',
    description: 'Allow creating users within a company',
  },
  {
    name: 'company_accounts:update',
    displayName: 'Update company user',
    description: 'Allow updating users within a company',
  },
  {
    name: 'company_accounts:delete',
    displayName: 'Delete company user',
    description: 'Allow deleting users within a company',
  },
  {
    name: 'company_users:read',
    displayName: 'Read company users',
    description: 'Allow listing active company users within the current tenant',
  },
  {
    name: 'company_users:create',
    displayName: 'Create company users',
    description: 'Allow adding existing users to the current company tenant',
  },
  {
    name: 'company_users:update',
    displayName: 'Update company users',
    description:
      'Allow assigning roles and direct permissions to company users',
  },
  {
    name: 'company_users:delete',
    displayName: 'Delete company users',
    description: 'Allow removing users from the current company tenant',
  },
  {
    name: 'company_data:read',
    displayName: 'View company data',
    description: 'Allow reading company-owned data',
  },
  {
    name: 'company_data:update',
    displayName: 'Update company data',
    description: 'Allow updating company-owned data',
  },
  // Company CRUD compat
  {
    name: 'companies:create',
    displayName: 'Create companies',
    description: 'Authorize company creation operations',
  },
  {
    name: 'companies:read',
    displayName: 'Read companies',
    description: 'Authorize company listing operations',
  },
  {
    name: 'companies:update',
    displayName: 'Update companies',
    description: 'Authorize company update operations',
  },
  {
    name: 'companies:delete',
    displayName: 'Delete companies',
    description: 'Authorize company delete operations',
  },
  // Users
  {
    name: 'users:read',
    displayName: 'Read users',
    description: 'Authorize user listing operations',
  },
  {
    name: 'users:create',
    displayName: 'Create users',
    description: 'Authorize user creation operations',
  },
  {
    name: 'users:update',
    displayName: 'Update users',
    description: 'Authorize user update operations',
  },
  {
    name: 'users:delete',
    displayName: 'Delete users',
    description: 'Authorize user delete operations',
  },
  {
    name: 'users:assign-role',
    displayName: 'Assign user roles',
    description: 'Authorize role assignment operations',
  },
  {
    name: 'users:revoke-role',
    displayName: 'Revoke user roles',
    description: 'Authorize role revocation operations',
  },
  {
    name: 'users:manage-2fa',
    displayName: 'Manage user 2FA',
    description:
      'Allow administrators to enable or disable two-factor authentication for company users',
  },
  {
    name: 'users:enable-2fa',
    displayName: 'Enable user 2FA',
    description:
      'Allow administrators to enable two-factor authentication for company users',
  },
  {
    name: 'users:disable-2fa',
    displayName: 'Disable user 2FA',
    description:
      'Allow administrators to disable two-factor authentication for company users',
  },
  // Roles
  {
    name: 'roles:read',
    displayName: 'Read roles',
    description: 'Authorize role listing operations',
  },
  {
    name: 'roles:create',
    displayName: 'Create roles',
    description: 'Authorize role creation operations',
  },
  {
    name: 'roles:update',
    displayName: 'Update roles',
    description: 'Authorize role update operations',
  },
  {
    name: 'roles:delete',
    displayName: 'Delete roles',
    description: 'Authorize role delete operations',
  },
  {
    name: 'roles:assign-permission',
    displayName: 'Assign permission to role',
    description:
      'Allow assigning a permission to a role, including system-generated roles',
  },
  {
    name: 'roles:revoke-permission',
    displayName: 'Revoke permission from role',
    description:
      'Allow revoking a permission from a role, including system-generated roles',
  },
  // Permissions
  {
    name: 'permissions:read',
    displayName: 'Read permissions',
    description: 'Authorize permission listing operations',
  },
  {
    name: 'security_events:read',
    displayName: 'Read security events',
    description:
      'Allow viewing authentication, authorization and security audit events',
  },
  {
    name: 'identity_audit:read',
    displayName: 'Read identity change audit',
    description:
      'View and export the audit history of name, email and phone changes for users and employees',
  },
  {
    name: 'identity_audit:rollback',
    displayName: 'Roll back identity changes',
    description:
      'Roll back the latest name, email or phone change for a user/employee',
  },
  {
    name: 'permissions:create',
    displayName: 'Create permissions',
    description: 'Authorize permission creation operations',
  },
  {
    name: 'permissions:update',
    displayName: 'Update permissions',
    description: 'Authorize permission update operations',
  },
  {
    name: 'permissions:delete',
    displayName: 'Delete permissions',
    description: 'Authorize permission delete operations',
  },
  // Branches
  {
    name: 'branches:read',
    displayName: 'Read branches',
    description: 'Allow listing and viewing company branches',
  },
  {
    name: 'branches:create',
    displayName: 'Create branches',
    description: 'Allow creating company branches',
  },
  {
    name: 'branches:update',
    displayName: 'Update branches',
    description: 'Allow updating company branches',
  },
  {
    name: 'branches:delete',
    displayName: 'Delete branches',
    description: 'Allow deleting company branches',
  },
  {
    name: 'branches:manage-access',
    displayName: 'Manage branch access',
    description:
      'Allow granting and revoking branch-level access for company users',
  },
  // Departments
  {
    name: 'departments:read',
    displayName: 'Read departments',
    description: 'Allow listing and viewing company departments',
  },
  {
    name: 'departments:create',
    displayName: 'Create departments',
    description: 'Allow creating company departments',
  },
  {
    name: 'departments:update',
    displayName: 'Update departments',
    description: 'Allow updating company departments',
  },
  {
    name: 'departments:delete',
    displayName: 'Delete departments',
    description: 'Allow deleting company departments',
  },
  {
    name: 'departments:manage-access',
    displayName: 'Manage department access',
    description: 'Allow granting and revoking department-level user access',
  },
  {
    name: 'data_scope:company',
    displayName: 'Company-wide data scope',
    description: 'Allow access to authorized records across the active company',
  },
  {
    name: 'data_scope:branch',
    displayName: 'Branch data scope',
    description: 'Restrict access to specifically assigned branches',
  },
  {
    name: 'data_scope:department',
    displayName: 'Department data scope',
    description: 'Restrict access to assigned or managed departments',
  },
  {
    name: 'data_scope:team',
    displayName: 'Reporting team data scope',
    description: 'Restrict access to the user and direct reporting employees',
  },
  {
    name: 'data_scope:self',
    displayName: 'Self data scope',
    description: 'Restrict access to the authenticated employee record',
  },
  // Positions
  {
    name: 'positions:read',
    displayName: 'Read positions',
    description: 'Allow listing and viewing company positions',
  },
  {
    name: 'positions:create',
    displayName: 'Create positions',
    description: 'Allow creating company positions',
  },
  {
    name: 'positions:update',
    displayName: 'Update positions',
    description: 'Allow updating company positions',
  },
  {
    name: 'positions:delete',
    displayName: 'Delete positions',
    description: 'Allow deleting company positions',
  },
  {
    name: 'positions:assign-department',
    displayName: 'Assign positions to departments',
    description:
      'Allow assigning and removing department-position relationships',
  },
  // Employees
  {
    name: 'recruitment:request',
    displayName: 'Open hiring requests',
    description:
      'Use the hiring request workspace for requests assigned to you',
  },
  {
    name: 'privacy_requests:manage',
    displayName: 'Manage data protection requests',
    description:
      'Assign, verify and resolve the company’s data protection requests',
  },
  {
    name: 'privacy_requests:assign-access',
    displayName: 'Designate data protection case staff',
    description: 'Delegate access to the data protection case register',
  },
  {
    name: 'hr_notifications:receive',
    displayName: 'Receive HR team alerts',
    description:
      'Receive company-wide HR onboarding, offboarding and HR event alerts through assigned roles',
  },
  {
    name: 'recruitment:manage',
    displayName: 'Manage recruitment',
    description:
      'Manage recruitment requests and candidates throughout the company',
  },
  {
    name: 'recruitment:finance-review',
    displayName: 'Review hiring budgets and offers',
    description:
      'Approve or reject hiring budgets and approve company job offers',
  },
  {
    name: 'employees:read',
    displayName: 'Read employees',
    description: 'Allow listing and viewing employee profiles',
  },
  {
    name: EMPLOYEE_SENSITIVE_PERMISSIONS.bankNumber,
    displayName: 'Read full employee bank account numbers',
    description: 'View full bank account numbers within employee scope.',
  },
  {
    name: EMPLOYEE_SENSITIVE_PERMISSIONS.identificationNumber,
    displayName: 'Read full employee identification numbers',
    description: 'View full identification numbers within employee scope.',
  },
  {
    name: EMPLOYEE_SENSITIVE_PERMISSIONS.identificationCopy,
    displayName: 'Download employee identification copies',
    description: 'Download identification copies within employee scope.',
  },
  {
    name: 'employees:create',
    displayName: 'Create employees',
    description: 'Allow creating employee profiles for existing company users',
  },
  {
    name: 'employees:update',
    displayName: 'Update employees',
    description: 'Allow updating employee profiles and documents',
  },
  {
    name: 'external_workers:read',
    displayName: 'View external workers',
    description:
      'View external worker engagements and agreements in the active company',
  },
  {
    name: 'employment_classification:reports',
    displayName: 'View employment classification reports',
    description:
      'View classification and expiry counts within the granted employee scope',
  },
  {
    name: 'external_workers:manage',
    displayName: 'Manage external workers',
    description:
      'Create and update external engagements and supporting documents in the active company',
  },
  {
    name: 'employment_contracts:read',
    displayName: 'View employment contracts',
    description:
      'Allow viewing employment contracts within the granted employee scope',
  },
  {
    name: 'employment_contracts:manage',
    displayName: 'Manage employment contracts',
    description:
      'Allow issuing and attaching employment contracts within the granted employee scope',
  },
  {
    name: 'employment_contracts:self',
    displayName: 'View and sign own employment contracts',
    description:
      'Allow employees to view, download and sign their own employment contracts',
  },
  {
    name: 'contract_signatories:manage',
    displayName: 'Manage company contract signatories',
    description:
      'Allow designating and revoking employees authorized to sign employment contracts on behalf of the company',
  },
  {
    name: 'employees:delete',
    displayName: 'Delete employees',
    description: 'Allow deleting employee profiles',
  },
  {
    name: 'default_avatars:read',
    displayName: 'Read default avatars',
    description: 'Allow viewing the company default avatar library',
  },
  {
    name: 'default_avatars:create',
    displayName: 'Create default avatars',
    description: 'Allow adding new default avatar templates',
  },
  {
    name: 'default_avatars:update',
    displayName: 'Update default avatars',
    description: 'Allow updating default avatar metadata and defaults',
  },
  {
    name: 'default_avatars:delete',
    displayName: 'Delete default avatars',
    description: 'Allow deleting default avatar templates that are not in use',
  },
  {
    name: 'employees:change-status',
    displayName: 'Change employee status',
    description: 'Allow managing employee lifecycle statuses',
  },
  {
    name: 'employees:force-exit-status',
    displayName: 'Force employee exit status',
    description:
      'Allow applying exit-related employee statuses outside the offboarding workflow',
  },
  {
    name: 'employee_numbering:read',
    displayName: 'Read employee numbering',
    description:
      'Allow viewing company employee-number configuration and next-sequence settings',
  },
  {
    name: 'employee_numbering:update',
    displayName: 'Update employee numbering',
    description:
      'Allow configuring the employee number prefix for the active company',
  },
  {
    name: 'employee_assignments:read',
    displayName: 'Read employee assignments',
    description:
      'Allow viewing employee assignment history and current branch, department, position and reporting-line data',
  },
  {
    name: 'employee_assignments:update',
    displayName: 'Update employee assignments',
    description:
      'Allow changing employee branch, department, position, manager, grade and cost centre assignments',
  },
  {
    name: 'employee_assignments:correct-record',
    displayName: 'Correct Employee Assignment Records',
    description:
      'Correct current or historic assignment records with an auditable reason',
  },
  {
    name: 'employee_import:download-template',
    displayName: 'Download employee import template',
    description: 'Allow downloading the employee Excel import template',
  },
  {
    name: 'employee_import:preview',
    displayName: 'Preview employee imports',
    description:
      'Allow uploading employee Excel files for validation preview before import',
  },
  {
    name: 'employee_import:execute',
    displayName: 'Execute employee imports',
    description: 'Allow confirming and executing employee Excel imports',
  },
  {
    name: 'employee_import:read-history',
    displayName: 'View employee import history',
    description: 'Allow viewing employee Excel import history and summaries',
  },
  {
    name: 'employee_import:download-result',
    displayName: 'Download employee import results',
    description: 'Allow downloading employee Excel import result workbooks',
  },
  {
    name: 'employee_grades:read',
    displayName: 'Read employee grades',
    description: 'Allow listing and viewing employee grades',
  },
  {
    name: 'employee_grades:create',
    displayName: 'Create employee grades',
    description: 'Allow creating employee grades',
  },
  {
    name: 'employee_grades:update',
    displayName: 'Update employee grades',
    description: 'Allow updating employee grades',
  },
  {
    name: 'employee_grades:delete',
    displayName: 'Delete employee grades',
    description: 'Allow deleting employee grades',
  },
  {
    name: 'cost_centers:read',
    displayName: 'Read cost centers',
    description: 'Allow listing and viewing company cost centers',
  },
  {
    name: 'cost_centers:create',
    displayName: 'Create cost centers',
    description: 'Allow creating company cost centers',
  },
  {
    name: 'cost_centers:update',
    displayName: 'Update cost centers',
    description: 'Allow updating company cost centers',
  },
  {
    name: 'cost_centers:delete',
    displayName: 'Delete cost centers',
    description: 'Allow deleting company cost centers',
  },
  // Leave types
  {
    name: 'leave_types:read',
    displayName: 'Read leave types',
    description: 'Allow listing and viewing leave types',
  },
  {
    name: 'leave_types:create',
    displayName: 'Create leave types',
    description: 'Allow creating leave types',
  },
  {
    name: 'leave_types:update',
    displayName: 'Update leave types',
    description: 'Allow updating leave types',
  },
  {
    name: 'leave_types:delete',
    displayName: 'Delete leave types',
    description: 'Allow deleting leave types',
  },
  // Leave policies
  {
    name: 'leave_policies:read',
    displayName: 'Read leave policies',
    description: 'Allow listing and viewing leave policies',
  },
  {
    name: 'leave_policies:create',
    displayName: 'Create leave policies',
    description: 'Allow creating leave policies',
  },
  {
    name: 'leave_policies:update',
    displayName: 'Update leave policies',
    description: 'Allow updating leave policies',
  },
  {
    name: 'leave_policies:delete',
    displayName: 'Delete leave policies',
    description: 'Allow deleting leave policies',
  },
  // Leave workflows
  {
    name: 'leave_workflows:read',
    displayName: 'Read leave workflows',
    description: 'Allow listing and viewing leave workflows',
  },
  {
    name: 'leave_workflows:create',
    displayName: 'Create leave workflows',
    description: 'Allow creating leave workflows',
  },
  {
    name: 'leave_workflows:update',
    displayName: 'Update leave workflows',
    description: 'Allow updating leave workflows',
  },
  {
    name: 'leave_workflows:delete',
    displayName: 'Delete leave workflows',
    description: 'Allow deleting leave workflows',
  },
  // Holidays
  {
    name: 'holidays:read',
    displayName: 'Read holidays',
    description: 'Allow listing and viewing holidays',
  },
  {
    name: 'holidays:create',
    displayName: 'Create holidays',
    description: 'Allow creating holidays',
  },
  {
    name: 'holidays:update',
    displayName: 'Update holidays',
    description: 'Allow updating holidays',
  },
  {
    name: 'holidays:delete',
    displayName: 'Delete holidays',
    description: 'Allow deleting holidays',
  },
  // Leave balances
  {
    name: 'leave_balances:read',
    displayName: 'Read leave balances',
    description: 'Allow listing and viewing leave balances',
  },
  {
    name: 'leave_balances:adjust',
    displayName: 'Administer leave balance adjustments',
    description:
      'Manage, generate, carry forward and manually adjust balances within the assigned scope',
  },
  {
    name: 'leave_balances:adjust-manually',
    displayName: 'Manually adjust leave balances',
    description: 'Apply a manual balance adjustment within the assigned scope',
  },
  {
    name: 'leave_balances:list',
    displayName: 'View leave balances',
    description: 'Allow viewing leave balances for accessible employees',
  },
  {
    name: 'leave_balances:read-own',
    displayName: 'View own leave balances',
    description: 'Allow employees to view only their own leave balances',
  },
  {
    name: 'leave_balances:manage',
    displayName: 'Manage leave balances',
    description: 'Allow managing leave balances across accessible employees',
  },
  {
    name: 'leave_balances:generate',
    displayName: 'Generate leave balances',
    description: 'Allow generating yearly leave balances',
  },
  {
    name: 'leave_balances:carry-forward',
    displayName: 'Carry forward leave balances',
    description: 'Allow recalculating carry-forward leave balances',
  },
  {
    name: 'leave_balances:export',
    displayName: 'Export leave balances',
    description:
      'Allow downloading the leave balance template with current balances for accessible employees',
  },
  {
    name: 'leave_balances:import',
    displayName: 'Bulk import leave balances',
    description:
      'Allow uploading, validating and confirming leave balance bulk imports in strict mode',
  },
  {
    name: 'leave_balances:import-partial',
    displayName: 'Import valid leave balance rows only',
    description:
      'Allow confirming a leave balance bulk import that skips invalid rows',
  },
  {
    name: 'leave_balances:read-import-history',
    displayName: 'View leave balance import history',
    description:
      'Allow viewing leave balance import batches, their rows and error reports',
  },
  // Leave requests
  {
    name: 'leave_requests:read',
    displayName: 'Read leave requests',
    description: 'Allow listing and viewing leave requests',
  },
  {
    name: 'leave_requests:create',
    displayName: 'Create leave requests',
    description: 'Allow creating leave requests',
  },
  {
    name: 'leave_requests:read-draft',
    displayName: 'View Employee Leave Drafts',
    description: 'Read drafts within the assigned scope',
  },
  {
    name: 'leave_requests:read-clinical',
    displayName: 'View Clinical Leave Evidence',
    description:
      'Read clinical details and certificates within the assigned scope',
  },
  {
    name: 'leave_requests:record-return',
    displayName: 'Record Return from Leave',
    description: 'Record expected and actual return dates with evidence',
  },
  {
    name: 'leave_requests:reassign',
    displayName: 'Reassign Leave Approvals',
    description: 'Reassign an active leave approval within the assigned scope',
  },
  {
    name: 'leave_requests:update',
    displayName: 'Update leave requests',
    description: 'Allow updating leave request documents and medical details',
  },
  {
    name: 'leave_requests:approve',
    displayName: 'Approve leave requests',
    description: 'Allow approving or rejecting leave requests',
  },
  {
    name: 'leave_requests:cancel',
    displayName: 'Cancel leave requests',
    description: 'Allow cancelling leave requests',
  },
  {
    name: 'leave_requests:override',
    displayName: 'Act in place of the manager on leave requests',
    description:
      'Allow HR to approve, reject or return a leave request at the manager stage when the manager is unavailable (reason required, audited)',
  },
  {
    name: 'leave_requests:hr_record',
    displayName: 'Record leave on behalf of employees',
    description:
      'Record, activate, edit and cancel leave for employees without the approval workflow, including past dates, balance overrides (reason required) and dates with clock-ins. Every change is audited.',
  },
  {
    name: 'leave_requests:hr_record_settings',
    displayName: 'Manage HR leave recording settings',
    description:
      'Decide whether HR may record their own leave without approval, and be notified each time they do.',
  },
  {
    name: 'leave_operations:read',
    displayName: 'View Leave Operations',
    description:
      'View leave configuration readiness, backfill previews, payroll reconciliation and operations history',
  },
  {
    name: 'leave_operations:execute',
    displayName: 'Run Leave Operations',
    description:
      'Apply or revert the leave allocation backfill and retry encashment payroll handoffs (confirmation required, audited)',
  },
  {
    name: 'leave_balance_recalculation:preview',
    displayName: 'Preview Leave Balance Recalculation',
    description:
      'Run a leave balance recalculation preview (dry run, changes nothing)',
  },
  {
    name: 'leave_balance_recalculation:employee',
    displayName: 'Recalculate Employee Leave Balance',
    description:
      "Apply previewed corrections to one employee's leave balances (reason required, audited)",
  },
  {
    name: 'leave_balance_recalculation:bulk',
    displayName: 'Bulk Leave Balance Recalculation',
    description:
      'Preview and submit department, branch or company-wide leave balance recalculations',
  },
  {
    name: 'leave_balance_recalculation:approve',
    displayName: 'Approve Leave Balance Recalculation',
    description:
      'Approve bulk leave balance corrections submitted by someone else',
  },
  {
    name: 'leave_balance_recalculation:history',
    displayName: 'View Leave Balance Recalculation History',
    description: 'View recalculation runs, their lines and reports',
  },
  {
    name: 'leave_balances:override_cap',
    displayName: 'Credit leave above the maximum accumulation',
    description:
      'Allow a manual adjustment or comp-off credit to exceed the policy maximum accumulation (reason required, audited)',
  },
  // Leave policy engine (versions, rollover, statutory, encashment payroll)
  {
    name: 'leave_policies:approve',
    displayName: 'Approve and activate leave policy versions',
    description:
      'Approve a draft leave policy version and set the date it takes effect',
  },
  {
    name: 'leave_rollover:read',
    displayName: 'View leave year-end rollover runs',
    description: 'View rollover previews, results and reports',
  },
  {
    name: 'leave_rollover:manage',
    displayName: 'Prepare leave year-end rollover runs',
    description: 'Generate and refresh rollover previews and submit them',
  },
  {
    name: 'leave_rollover:approve',
    displayName: 'Approve and post leave year-end rollover runs',
    description:
      'Approve a rollover run and post carry-forward, encashment and lapse to the leave ledger',
  },
  {
    name: 'leave_statutory:read',
    displayName: 'View statutory leave rules',
    description: 'View jurisdiction statutory leave rule sets',
  },
  {
    name: 'leave_statutory:manage',
    displayName: 'Edit statutory leave rules',
    description: 'Create and edit draft statutory leave rule sets',
  },
  {
    name: 'leave_statutory:approve',
    displayName: 'Approve statutory leave rules',
    description:
      'Record legal verification and activate a statutory leave rule set',
  },
  {
    name: 'leave_encashment:override_amount',
    displayName: 'Override a calculated leave encashment amount',
    description:
      'Replace the policy-calculated encashment amount (reason required, audited)',
  },
  {
    name: 'leave_encashment:finance_confirm',
    displayName: 'Confirm leave encashment payroll treatment',
    description:
      'Confirm the GL account, tax and pension treatment of leave payroll components',
  },
  // Attendance policies
  {
    name: 'attendance_policies:read',
    displayName: 'Read attendance policies',
    description: 'Allow listing and viewing attendance policies',
  },
  {
    name: 'attendance_policies:create',
    displayName: 'Create attendance policies',
    description: 'Allow creating attendance policies',
  },
  {
    name: 'attendance_policies:update',
    displayName: 'Update attendance policies',
    description: 'Allow updating and activating attendance policies',
  },
  {
    name: 'attendance_policies:delete',
    displayName: 'Delete attendance policies',
    description: 'Allow deleting attendance policies',
  },
  // Attendance holiday groups
  {
    name: 'attendance_holiday_groups:read',
    displayName: 'Read attendance holiday groups',
    description: 'Allow listing and viewing attendance holiday groups',
  },
  {
    name: 'attendance_holiday_groups:create',
    displayName: 'Create attendance holiday groups',
    description: 'Allow creating attendance holiday groups',
  },
  {
    name: 'attendance_holiday_groups:update',
    displayName: 'Update attendance holiday groups',
    description: 'Allow updating attendance holiday groups',
  },
  {
    name: 'attendance_holiday_groups:delete',
    displayName: 'Delete attendance holiday groups',
    description: 'Allow deleting attendance holiday groups',
  },
  // Attendance holidays
  {
    name: 'attendance_holidays:read',
    displayName: 'Read attendance holidays',
    description: 'Allow listing and viewing attendance holidays',
  },
  {
    name: 'attendance_holidays:create',
    displayName: 'Create attendance holidays',
    description: 'Allow creating attendance holidays',
  },
  {
    name: 'attendance_holidays:update',
    displayName: 'Update attendance holidays',
    description: 'Allow updating attendance holidays',
  },
  {
    name: 'attendance_holidays:delete',
    displayName: 'Delete attendance holidays',
    description: 'Allow deleting attendance holidays',
  },
  // Attendance devices
  {
    name: 'attendance_devices:read',
    displayName: 'Read attendance devices',
    description: 'Allow listing and viewing attendance devices',
  },
  {
    name: 'attendance_devices:create',
    displayName: 'Create attendance devices',
    description: 'Allow creating attendance devices',
  },
  {
    name: 'attendance_devices:update',
    displayName: 'Update attendance devices',
    description: 'Allow updating attendance devices',
  },
  {
    name: 'attendance_devices:delete',
    displayName: 'Delete attendance devices',
    description: 'Allow deleting attendance devices',
  },
  // Access doors
  {
    name: 'access_doors:read',
    displayName: 'Read access doors',
    description: 'Allow listing and viewing access doors',
  },
  {
    name: 'access_doors:create',
    displayName: 'Create access doors',
    description: 'Allow creating access doors',
  },
  {
    name: 'access_doors:update',
    displayName: 'Update access doors',
    description: 'Allow updating and syncing access doors',
  },
  {
    name: 'access_doors:delete',
    displayName: 'Delete access doors',
    description: 'Allow deleting access doors',
  },
  // Access organizations
  {
    name: 'access_organizations:read',
    displayName: 'Read access organizations',
    description: 'Allow listing and viewing access organizations',
  },
  {
    name: 'access_organizations:create',
    displayName: 'Create access organizations',
    description: 'Allow creating access organizations',
  },
  {
    name: 'access_organizations:update',
    displayName: 'Update access organizations',
    description: 'Allow updating and syncing access organizations',
  },
  {
    name: 'access_organizations:delete',
    displayName: 'Delete access organizations',
    description: 'Allow deleting access organizations',
  },
  // Access schedule templates
  {
    name: 'access_schedule_templates:read',
    displayName: 'Read access schedule templates',
    description: 'Allow listing and viewing access schedule templates',
  },
  {
    name: 'access_schedule_templates:create',
    displayName: 'Create access schedule templates',
    description: 'Allow creating access schedule templates',
  },
  {
    name: 'access_schedule_templates:update',
    displayName: 'Update access schedule templates',
    description: 'Allow updating access schedule templates',
  },
  {
    name: 'access_schedule_templates:delete',
    displayName: 'Delete access schedule templates',
    description: 'Allow deleting access schedule templates',
  },
  // Access week plans
  {
    name: 'access_week_plans:read',
    displayName: 'Read access week plans',
    description: 'Allow listing and viewing access week plans',
  },
  {
    name: 'access_week_plans:create',
    displayName: 'Create access week plans',
    description: 'Allow creating access week plans',
  },
  {
    name: 'access_week_plans:update',
    displayName: 'Update access week plans',
    description: 'Allow updating access week plans',
  },
  {
    name: 'access_week_plans:delete',
    displayName: 'Delete access week plans',
    description: 'Allow deleting access week plans',
  },
  // Access groups
  {
    name: 'access_groups:read',
    displayName: 'Read access groups',
    description: 'Allow listing and viewing access groups',
  },
  {
    name: 'access_groups:create',
    displayName: 'Create access groups',
    description: 'Allow creating access groups',
  },
  {
    name: 'access_groups:update',
    displayName: 'Update access groups',
    description: 'Allow updating and syncing access groups',
  },
  {
    name: 'access_groups:delete',
    displayName: 'Delete access groups',
    description: 'Allow deleting access groups',
  },
  // Employee access credentials
  {
    name: 'employee_access_credentials:read',
    displayName: 'Read employee access credentials',
    description: 'Allow viewing employee access credentials',
  },
  {
    name: 'employee_access_credentials:create',
    displayName: 'Create employee access credentials',
    description: 'Allow creating employee access credentials',
  },
  {
    name: 'employee_access_credentials:update',
    displayName: 'Update employee access credentials',
    description: 'Allow updating employee access credentials',
  },
  {
    name: 'employee_access_credentials:delete',
    displayName: 'Delete employee access credentials',
    description: 'Allow deleting employee access credentials',
  },
  // Employee device assignments
  {
    name: 'employee_device_assignments:read',
    displayName: 'Read employee device assignments',
    description:
      'Allow viewing employee device assignments and Hikvision device users',
  },
  {
    name: 'employee_device_assignments:create',
    displayName: 'Create employee device assignments',
    description: 'Allow assigning employees to devices',
  },
  {
    name: 'employee_device_assignments:update',
    displayName: 'Update employee device assignments',
    description:
      'Allow updating employee device assignments and device user details',
  },
  {
    name: 'employee_device_assignments:delete',
    displayName: 'Delete employee device assignments',
    description: 'Allow removing employee device assignments',
  },
  // Access control sync
  {
    name: 'access_control_sync:execute',
    displayName: 'Execute access control sync',
    description: 'Allow triggering centralized access control synchronization',
  },
  // Hikvision
  {
    name: 'hikvision_attendance:read',
    displayName: 'Read Hikvision attendance logs',
    description:
      'Allow listing and viewing Hikvision attendance logs and capabilities',
  },
  {
    name: 'hikvision_attendance:sync',
    displayName: 'Sync Hikvision attendance',
    description:
      'Allow pulling and syncing Hikvision attendance events from devices',
  },
  // Attendance checkpoints
  {
    name: 'attendance_checkpoints:read',
    displayName: 'Read attendance checkpoints',
    description: 'Allow listing and viewing attendance checkpoints',
  },
  {
    name: 'attendance_checkpoints:create',
    displayName: 'Create attendance checkpoints',
    description: 'Allow creating attendance checkpoints',
  },
  {
    name: 'attendance_checkpoints:update',
    displayName: 'Update attendance checkpoints',
    description: 'Allow updating attendance checkpoints',
  },
  {
    name: 'attendance_checkpoints:delete',
    displayName: 'Delete attendance checkpoints',
    description: 'Allow deleting attendance checkpoints',
  },
  // Attendance geofences
  {
    name: 'attendance_geofences:read',
    displayName: 'Read attendance geofences',
    description: 'Allow listing and viewing attendance geofences',
  },
  {
    name: 'attendance_geofences:create',
    displayName: 'Create attendance geofences',
    description: 'Allow creating attendance geofences',
  },
  {
    name: 'attendance_geofences:update',
    displayName: 'Update attendance geofences',
    description: 'Allow updating attendance geofences',
  },
  {
    name: 'attendance_geofences:delete',
    displayName: 'Delete attendance geofences',
    description: 'Allow deleting attendance geofences',
  },
  // Attendance WiFi networks
  {
    name: 'attendance_wifi_networks:read',
    displayName: 'Read attendance WiFi networks',
    description: 'Allow listing and viewing attendance WiFi networks',
  },
  {
    name: 'attendance_wifi_networks:create',
    displayName: 'Create attendance WiFi networks',
    description: 'Allow creating attendance WiFi networks',
  },
  {
    name: 'attendance_wifi_networks:update',
    displayName: 'Update attendance WiFi networks',
    description: 'Allow updating attendance WiFi networks',
  },
  {
    name: 'attendance_wifi_networks:delete',
    displayName: 'Delete attendance WiFi networks',
    description: 'Allow deleting attendance WiFi networks',
  },
  // Attendance mobile punches
  {
    name: 'attendance_mobile_punches:read',
    displayName: 'Read attendance mobile punches',
    description: 'Allow viewing attendance mobile punches across the company',
  },
  {
    name: 'attendance_mobile_punches:create',
    displayName: 'Create attendance mobile punches',
    description:
      'Allow creating attendance mobile punches for company employees',
  },
  {
    name: 'attendance_mobile_punches:update',
    displayName: 'Update attendance mobile punches',
    description: 'Allow reviewing attendance mobile punch override requests',
  },
  // Attendance device sync logs
  {
    name: 'attendance_device_sync_logs:read',
    displayName: 'Read attendance device sync logs',
    description: 'Allow listing and viewing attendance device sync logs',
  },
  {
    name: 'attendance_device_sync_logs:create',
    displayName: 'Create attendance device sync logs',
    description: 'Allow creating attendance device sync logs',
  },
  // Attendance processing
  {
    name: 'attendance_processing:update',
    displayName: 'Update attendance processing',
    description:
      'Manage attendance retention settings and reviewed processing changes',
  },
  {
    name: 'attendance_processing:read',
    displayName: 'Read attendance processing',
    description: 'Allow viewing attendance processing jobs and unmatched logs',
  },
  {
    name: 'attendance_processing:execute',
    displayName: 'Execute attendance processing',
    description: 'Allow running attendance processing from raw logs',
  },
  {
    name: 'attendance_recalculation:execute',
    displayName: 'Execute attendance recalculation',
    description: 'Allow queueing and running attendance recalculation jobs',
  },
  {
    name: 'attendance_summaries:read',
    displayName: 'Read attendance summaries',
    description: 'Allow viewing processed daily attendance summaries',
  },
  {
    name: 'team_attendance:read',
    displayName: 'Read team attendance',
    description:
      'View attendance for the employee’s department or the assigned attendance administration scope',
  },
  {
    name: 'manager_self_service:read',
    displayName: 'Access manager self-service',
    description:
      'Allow access to the manager self-service dashboard and action inbox',
  },
  {
    name: 'manager_team:read',
    displayName: 'Read authorized team members',
    description: 'Allow listing employees within the manager data scope',
  },
  {
    name: 'action_items:read-own',
    displayName: 'Read own action items',
    description: "Allow reading the current user's action inbox",
  },
  {
    name: 'dashboard:employee',
    displayName: 'Read employee dashboard',
    description: 'Allow viewing the employee self-service dashboard',
  },
  {
    name: 'dashboard:manager',
    displayName: 'Read manager dashboard',
    description: 'Allow viewing the manager dashboard',
  },
  {
    name: 'dashboard:hr',
    displayName: 'Read HR dashboard',
    description: 'Allow viewing the HR operational dashboard',
  },
  {
    name: 'dashboard:management',
    displayName: 'Read management dashboard',
    description: 'Allow viewing the executive management dashboard',
  },
  {
    name: 'notifications:test',
    displayName: 'Send test notifications',
    description: 'Allow sending test notifications to any company user',
  },
  {
    name: 'notifications:delivery-logs-read',
    displayName: 'Read notification delivery logs',
    description: 'Allow viewing queued notification delivery history',
  },
  {
    name: 'notifications:mail-logs-read',
    displayName: 'Read notification mail logs',
    description: 'Allow viewing queued notification email history',
  },
  {
    name: 'notifications:mail-logs-retry',
    displayName: 'Retry notification mail logs',
    description: 'Allow retrying failed queued notification emails',
  },
  {
    name: 'notifications:broadcast',
    displayName: 'Send company broadcasts',
    description:
      'Queue announcements for active employees across the active company using enabled notification channels.',
  },
  {
    name: 'notifications:settings-read',
    displayName: 'Read notification channel settings',
    description: 'Allow viewing email and in-app notification channel settings',
  },
  {
    name: 'notifications:settings-update',
    displayName: 'Update notification channel settings',
    description:
      'Allow updating email and in-app notification channel settings',
  },
  {
    name: 'sms:settings-read',
    displayName: 'Read SMS settings',
    description: 'Allow viewing SMS global settings and registry configuration',
  },
  {
    name: 'sms:settings-update',
    displayName: 'Update SMS settings',
    description:
      'Allow updating SMS global settings and registry configuration',
  },
  {
    name: 'sms:logs-read',
    displayName: 'Read SMS logs',
    description: 'Allow viewing SMS notification delivery history',
  },
  {
    name: 'sms:logs-retry',
    displayName: 'Retry SMS logs',
    description: 'Allow retrying failed SMS notifications',
  },
  {
    name: 'sms:test',
    displayName: 'Send test SMS',
    description: 'Allow sending administrator SMS tests',
  },
  {
    name: 'notification_preferences:manage-own',
    displayName: 'Manage own notification preferences',
    description:
      "Allow managing the current user's own notification channel preferences",
  },
  {
    name: 'attendance_business_trips:read',
    displayName: 'Read attendance business trips',
    description: 'Allow viewing attendance business trips',
  },
  {
    name: 'attendance_business_trips:create',
    displayName: 'Create attendance business trips',
    description: 'Allow creating attendance business trips',
  },
  {
    name: 'attendance_business_trips:update',
    displayName: 'Update attendance business trips',
    description: 'Allow editing or submitting draft attendance business trips',
  },
  {
    name: 'attendance_business_trips:approve',
    displayName: 'Approve attendance business trips',
    description: 'Allow approving or rejecting attendance business trips',
  },
  {
    name: 'attendance_business_trips:cancel',
    displayName: 'Cancel attendance business trips',
    description: 'Allow cancelling attendance business trips',
  },
  {
    name: 'attendance_business_trips:delete',
    displayName: 'Delete attendance business trips',
    description: 'Allow deleting attendance business trips',
  },
  // Shifts
  {
    name: 'shifts:read',
    displayName: 'Read shifts',
    description: 'Allow listing and viewing shifts',
  },
  {
    name: 'shifts:create',
    displayName: 'Create shifts',
    description: 'Allow creating shifts',
  },
  {
    name: 'shifts:update',
    displayName: 'Update shifts',
    description: 'Allow updating shifts',
  },
  {
    name: 'shifts:delete',
    displayName: 'Delete shifts',
    description: 'Allow deleting shifts',
  },
  // Shift breaks
  {
    name: 'shift_breaks:read',
    displayName: 'Read shift breaks',
    description: 'Allow listing and viewing shift breaks',
  },
  {
    name: 'shift_breaks:create',
    displayName: 'Create shift breaks',
    description: 'Allow creating shift breaks',
  },
  {
    name: 'shift_breaks:update',
    displayName: 'Update shift breaks',
    description: 'Allow updating shift breaks',
  },
  {
    name: 'shift_breaks:delete',
    displayName: 'Delete shift breaks',
    description: 'Allow deleting shift breaks',
  },
  // Shift overtime rules
  {
    name: 'shift_overtime_rules:read',
    displayName: 'Read shift overtime rules',
    description: 'Allow listing and viewing shift overtime rules',
  },
  {
    name: 'shift_overtime_rules:create',
    displayName: 'Create shift overtime rules',
    description: 'Allow creating shift overtime rules',
  },
  {
    name: 'shift_overtime_rules:update',
    displayName: 'Update shift overtime rules',
    description: 'Allow updating shift overtime rules',
  },
  {
    name: 'shift_overtime_rules:delete',
    displayName: 'Delete shift overtime rules',
    description: 'Allow deleting shift overtime rules',
  },
  // Shift attendance rules
  {
    name: 'shift_attendance_rules:read',
    displayName: 'Read shift attendance rules',
    description: 'Allow listing and viewing shift attendance rules',
  },
  {
    name: 'shift_attendance_rules:create',
    displayName: 'Create shift attendance rules',
    description: 'Allow creating shift attendance rules',
  },
  {
    name: 'shift_attendance_rules:update',
    displayName: 'Update shift attendance rules',
    description: 'Allow updating shift attendance rules',
  },
  {
    name: 'shift_attendance_rules:delete',
    displayName: 'Delete shift attendance rules',
    description: 'Allow deleting shift attendance rules',
  },
  // Shift assignments
  {
    name: 'shift_assignments:read',
    displayName: 'Read shift assignments',
    description: 'Allow listing and viewing shift assignments',
  },
  {
    name: 'shift_assignments:create',
    displayName: 'Create shift assignments',
    description: 'Allow creating shift assignments',
  },
  {
    name: 'shift_assignments:update',
    displayName: 'Update shift assignments',
    description: 'Allow updating shift assignments',
  },
  {
    name: 'shift_assignments:delete',
    displayName: 'Delete shift assignments',
    description: 'Allow deleting shift assignments',
  },
  // Shift rotation groups
  {
    name: 'shift_rotation_groups:read',
    displayName: 'Read shift rotation groups',
    description: 'Allow listing and viewing shift rotation groups',
  },
  {
    name: 'shift_rotation_groups:create',
    displayName: 'Create shift rotation groups',
    description: 'Allow creating shift rotation groups',
  },
  {
    name: 'shift_rotation_groups:update',
    displayName: 'Update shift rotation groups',
    description: 'Allow updating shift rotation groups',
  },
  {
    name: 'shift_rotation_groups:delete',
    displayName: 'Delete shift rotation groups',
    description: 'Allow deleting shift rotation groups',
  },
  // Shift rotation rules
  {
    name: 'shift_rotation_rules:read',
    displayName: 'Read shift rotation rules',
    description: 'Allow listing and viewing shift rotation rules',
  },
  {
    name: 'shift_rotation_rules:create',
    displayName: 'Create shift rotation rules',
    description: 'Allow creating shift rotation rules',
  },
  {
    name: 'shift_rotation_rules:update',
    displayName: 'Update shift rotation rules',
    description: 'Allow updating shift rotation rules',
  },
  {
    name: 'shift_rotation_rules:delete',
    displayName: 'Delete shift rotation rules',
    description: 'Allow deleting shift rotation rules',
  },
  // Shift schedules
  {
    name: 'shift_schedules:read',
    displayName: 'Read shift schedules',
    description: 'Allow listing and viewing shift schedules',
  },
  {
    name: 'shift_schedules:create',
    displayName: 'Create shift schedules',
    description: 'Allow creating shift schedules',
  },
  {
    name: 'shift_schedules:update',
    displayName: 'Update shift schedules',
    description: 'Allow updating shift schedules',
  },
  {
    name: 'rest_day_rotations:approve',
    displayName: 'Approve rest-day rotation proposals',
    description:
      'Review and approve or reject rest-day rotation proposals submitted by another user',
  },
  {
    name: 'shift_schedules:delete',
    displayName: 'Delete shift schedules',
    description: 'Allow deleting shift schedules',
  },
  // Shift change requests
  {
    name: 'shift_change_requests:read',
    displayName: 'Read shift change requests',
    description: 'Allow listing and viewing shift change requests',
  },
  {
    name: 'shift_change_requests:create',
    displayName: 'Create shift change requests',
    description: 'Allow creating shift change requests',
  },
  {
    name: 'shift_change_requests:update',
    displayName: 'Update shift change requests',
    description: 'Allow updating shift change requests',
  },
  {
    name: 'shift_change_requests:delete',
    displayName: 'Delete shift change requests',
    description: 'Allow deleting shift change requests',
  },
  // Shift templates
  {
    name: 'shift_templates:read',
    displayName: 'Read shift templates',
    description: 'Allow listing and viewing shift templates',
  },
  {
    name: 'shift_templates:create',
    displayName: 'Create shift templates',
    description: 'Allow creating shift templates',
  },
  {
    name: 'shift_templates:update',
    displayName: 'Update shift templates',
    description: 'Allow updating shift templates',
  },
  {
    name: 'shift_templates:delete',
    displayName: 'Delete shift templates',
    description: 'Allow deleting shift templates',
  },
  // Timetables
  {
    name: 'timetables:read',
    displayName: 'Read timetables',
    description: 'Allow listing and viewing timetables',
  },
  {
    name: 'timetables:create',
    displayName: 'Create timetables',
    description: 'Allow creating timetables',
  },
  {
    name: 'timetables:update',
    displayName: 'Update timetables',
    description: 'Allow updating timetables',
  },
  {
    name: 'timetables:delete',
    displayName: 'Delete timetables',
    description: 'Allow deleting timetables',
  },
  // Timetable days
  {
    name: 'timetable_days:read',
    displayName: 'Read timetable days',
    description: 'Allow listing and viewing timetable day configurations',
  },
  {
    name: 'timetable_days:create',
    displayName: 'Create timetable days',
    description: 'Allow creating timetable day configurations',
  },
  {
    name: 'timetable_days:update',
    displayName: 'Update timetable days',
    description: 'Allow updating timetable day configurations',
  },
  {
    name: 'timetable_days:delete',
    displayName: 'Delete timetable days',
    description: 'Allow deleting timetable day configurations',
  },
  // Timetable shift rules
  {
    name: 'timetable_shift_rules:read',
    displayName: 'Read timetable shift rules',
    description: 'Allow listing and viewing timetable shift rules',
  },
  {
    name: 'timetable_shift_rules:create',
    displayName: 'Create timetable shift rules',
    description: 'Allow creating timetable shift rules',
  },
  {
    name: 'timetable_shift_rules:update',
    displayName: 'Update timetable shift rules',
    description: 'Allow updating timetable shift rules',
  },
  {
    name: 'timetable_shift_rules:delete',
    displayName: 'Delete timetable shift rules',
    description: 'Allow deleting timetable shift rules',
  },
  // Employee timetables
  {
    name: 'employee_timetables:read',
    displayName: 'Read employee timetables',
    description: 'Allow listing and viewing employee timetable assignments',
  },
  {
    name: 'employee_timetables:create',
    displayName: 'Create employee timetables',
    description: 'Allow creating employee timetable assignments',
  },
  {
    name: 'employee_timetables:update',
    displayName: 'Update employee timetables',
    description: 'Allow updating employee timetable assignments',
  },
  {
    name: 'employee_timetables:delete',
    displayName: 'Delete employee timetables',
    description: 'Allow deleting employee timetable assignments',
  },
  // Timetable rotations
  {
    name: 'timetable_rotations:read',
    displayName: 'Read timetable rotations',
    description: 'Allow listing and viewing timetable rotations',
  },
  {
    name: 'timetable_rotations:create',
    displayName: 'Create timetable rotations',
    description: 'Allow creating timetable rotations',
  },
  {
    name: 'timetable_rotations:update',
    displayName: 'Update timetable rotations',
    description: 'Allow updating timetable rotations',
  },
  {
    name: 'timetable_rotations:delete',
    displayName: 'Delete timetable rotations',
    description: 'Allow deleting timetable rotations',
  },
  // Timetable rotation rules
  {
    name: 'timetable_rotation_rules:read',
    displayName: 'Read timetable rotation rules',
    description: 'Allow listing and viewing timetable rotation rules',
  },
  {
    name: 'timetable_rotation_rules:create',
    displayName: 'Create timetable rotation rules',
    description: 'Allow creating timetable rotation rules',
  },
  {
    name: 'timetable_rotation_rules:update',
    displayName: 'Update timetable rotation rules',
    description: 'Allow updating timetable rotation rules',
  },
  {
    name: 'timetable_rotation_rules:delete',
    displayName: 'Delete timetable rotation rules',
    description: 'Allow deleting timetable rotation rules',
  },
  // Timetable holiday rules
  {
    name: 'timetable_holiday_rules:read',
    displayName: 'Read timetable holiday rules',
    description: 'Allow listing and viewing timetable holiday rules',
  },
  {
    name: 'timetable_holiday_rules:create',
    displayName: 'Create timetable holiday rules',
    description: 'Allow creating timetable holiday rules',
  },
  {
    name: 'timetable_holiday_rules:update',
    displayName: 'Update timetable holiday rules',
    description: 'Allow updating timetable holiday rules',
  },
  {
    name: 'timetable_holiday_rules:delete',
    displayName: 'Delete timetable holiday rules',
    description: 'Allow deleting timetable holiday rules',
  },
  // Timetable attendance rules
  {
    name: 'timetable_attendance_rules:read',
    displayName: 'Read timetable attendance rules',
    description: 'Allow listing and viewing timetable attendance rules',
  },
  {
    name: 'timetable_attendance_rules:create',
    displayName: 'Create timetable attendance rules',
    description: 'Allow creating timetable attendance rules',
  },
  {
    name: 'timetable_attendance_rules:update',
    displayName: 'Update timetable attendance rules',
    description: 'Allow updating timetable attendance rules',
  },
  {
    name: 'timetable_attendance_rules:delete',
    displayName: 'Delete timetable attendance rules',
    description: 'Allow deleting timetable attendance rules',
  },
  // Timetable generated schedules
  {
    name: 'timetable_generated_schedules:read',
    displayName: 'Read timetable generated schedules',
    description: 'Allow listing and viewing timetable generated schedules',
  },
  {
    name: 'timetable_generated_schedules:create',
    displayName: 'Create timetable generated schedules',
    description: 'Allow creating timetable generated schedules',
  },
  {
    name: 'timetable_generated_schedules:update',
    displayName: 'Update timetable generated schedules',
    description: 'Allow updating timetable generated schedules',
  },
  {
    name: 'timetable_generated_schedules:delete',
    displayName: 'Delete timetable generated schedules',
    description: 'Allow deleting timetable generated schedules',
  },
  // Onboarding workflows
  {
    name: 'onboarding_workflows:read',
    displayName: 'Read onboarding workflows',
    description: 'Allow listing and viewing onboarding workflows',
  },
  {
    name: 'onboarding_workflows:create',
    displayName: 'Create onboarding workflows',
    description: 'Allow creating onboarding workflows',
  },
  {
    name: 'onboarding_workflows:update',
    displayName: 'Update onboarding workflows',
    description: 'Allow updating onboarding workflows',
  },
  {
    name: 'onboarding_workflows:delete',
    displayName: 'Delete onboarding workflows',
    description: 'Allow deactivating onboarding workflows',
  },
  // Onboarding requests
  {
    name: 'onboarding_requests:read',
    displayName: 'Read onboarding requests',
    description: 'Allow listing and viewing onboarding requests',
  },
  {
    name: 'onboarding_requests:create',
    displayName: 'Create onboarding requests',
    description: 'Allow creating onboarding requests',
  },
  {
    name: 'onboarding_requests:update',
    displayName: 'Update onboarding requests',
    description: 'Allow updating onboarding requests',
  },
  {
    name: 'onboarding_requests:approve',
    displayName: 'Approve onboarding requests',
    description: 'Allow approving and rejecting onboarding requests',
  },
  {
    name: 'onboarding_requests:complete',
    displayName: 'Complete onboarding requests',
    description: 'Allow finalizing onboarding requests',
  },
  {
    name: 'onboarding_requests:cancel',
    displayName: 'Cancel onboarding requests',
    description: 'Allow cancelling onboarding requests',
  },
  // Onboarding tasks
  {
    name: 'onboarding_tasks:read',
    displayName: 'Read onboarding tasks',
    description: 'Allow viewing onboarding tasks',
  },
  {
    name: 'onboarding_tasks:create',
    displayName: 'Create onboarding tasks',
    description: 'Allow creating onboarding tasks',
  },
  {
    name: 'onboarding_tasks:update',
    displayName: 'Update onboarding tasks',
    description: 'Allow reassigning or updating onboarding tasks',
  },
  {
    name: 'onboarding_tasks:complete',
    displayName: 'Complete onboarding tasks',
    description: 'Allow completing onboarding tasks',
  },
  // Onboarding documents
  {
    name: 'onboarding_documents:read',
    displayName: 'Read onboarding documents',
    description: 'Allow viewing onboarding documents',
  },
  {
    name: 'onboarding_documents:create',
    displayName: 'Create onboarding documents',
    description: 'Allow uploading onboarding documents',
  },
  {
    name: 'onboarding_documents:update',
    displayName: 'Update onboarding documents',
    description: 'Allow updating onboarding document metadata',
  },
  {
    name: 'onboarding_documents:verify',
    displayName: 'Verify onboarding documents',
    description: 'Allow verifying onboarding documents',
  },
  {
    name: 'onboarding_documents:delete',
    displayName: 'Delete onboarding documents',
    description: 'Allow deleting onboarding documents',
  },
  // Offboarding workflows
  {
    name: 'offboarding_workflows:read',
    displayName: 'Read offboarding workflows',
    description: 'Allow listing and viewing offboarding workflows',
  },
  {
    name: 'offboarding_workflows:create',
    displayName: 'Create offboarding workflows',
    description: 'Allow creating offboarding workflows',
  },
  {
    name: 'offboarding_workflows:update',
    displayName: 'Update offboarding workflows',
    description: 'Allow updating offboarding workflows',
  },
  {
    name: 'offboarding_workflows:delete',
    displayName: 'Delete offboarding workflows',
    description: 'Allow deactivating offboarding workflows',
  },
  // Offboarding requests
  {
    name: 'offboarding_requests:read',
    displayName: 'Read offboarding requests',
    description: 'Allow listing and viewing offboarding requests',
  },
  {
    name: 'offboarding_requests:create',
    displayName: 'Create offboarding requests',
    description: 'Allow creating offboarding requests',
  },
  {
    name: 'offboarding_requests:update',
    displayName: 'Update offboarding requests',
    description: 'Allow updating offboarding requests',
  },
  {
    name: 'offboarding_requests:submit',
    displayName: 'Submit offboarding requests',
    description: 'Allow submitting offboarding requests to workflow',
  },
  {
    name: 'offboarding_requests:approve',
    displayName: 'Approve offboarding requests',
    description: 'Allow approving and rejecting offboarding requests',
  },
  {
    name: 'offboarding_requests:complete',
    displayName: 'Complete offboarding requests',
    description: 'Allow finalizing offboarding requests',
  },
  {
    name: 'offboarding_requests:cancel',
    displayName: 'Cancel offboarding requests',
    description: 'Allow cancelling offboarding requests',
  },
  // Offboarding tasks
  {
    name: 'offboarding_tasks:read',
    displayName: 'Read offboarding tasks',
    description: 'Allow viewing offboarding tasks',
  },
  {
    name: 'offboarding_tasks:create',
    displayName: 'Create offboarding tasks',
    description: 'Allow creating offboarding tasks',
  },
  {
    name: 'offboarding_tasks:complete',
    displayName: 'Complete offboarding tasks',
    description: 'Allow completing offboarding tasks',
  },
  {
    name: 'offboarding_tasks:reject',
    displayName: 'Reject offboarding tasks',
    description: 'Allow rejecting offboarding tasks',
  },
  // Offboarding clearances
  {
    name: 'offboarding_clearances:read',
    displayName: 'Read offboarding clearances',
    description: 'Allow viewing offboarding clearances',
  },
  {
    name: 'offboarding_clearances:create',
    displayName: 'Create offboarding clearances',
    description: 'Allow creating offboarding clearances',
  },
  {
    name: 'offboarding_clearances:complete',
    displayName: 'Complete offboarding clearances',
    description: 'Allow completing offboarding clearances',
  },
  // Offboarding documents
  {
    name: 'offboarding_documents:create',
    displayName: 'Create offboarding documents',
    description: 'Allow uploading offboarding documents',
  },
  {
    name: 'offboarding_documents:read',
    displayName: 'Read offboarding documents',
    description: 'Allow viewing offboarding documents',
  },
  {
    name: 'offboarding_documents:update',
    displayName: 'Update offboarding documents',
    description: 'Allow updating offboarding document metadata',
  },
  {
    name: 'offboarding_documents:delete',
    displayName: 'Delete offboarding documents',
    description: 'Allow deleting offboarding documents',
  },
  {
    name: 'offboarding_access:read',
    displayName: 'Read offboarding access-termination operations',
    description: 'Allow viewing offboarding access-termination operations',
  },
  {
    name: 'offboarding_access:retry',
    displayName: 'Retry failed access termination',
    description: 'Allow retrying a failed offboarding access termination',
  },
  {
    name: 'offboarding_access:emergency-terminate',
    displayName: 'Immediately terminate employee access',
    description:
      'Allow immediately scheduling emergency offboarding access termination',
  },
  {
    name: 'offboarding_requests:finalize',
    displayName: 'Finalize completed employee offboarding',
    description:
      'Allow finalizing an offboarding request after access termination completes',
  },
  {
    name: 'offboarding_assets:verify',
    displayName: 'Verify returned employee assets',
    description: 'Allow verifying condition and receipt of returned assets',
  },
  {
    name: 'offboarding_assets:waive',
    displayName: 'Waive unresolved employee assets',
    description: 'Allow waiving a missing or unresolved asset return',
  },
  {
    name: 'offboarding_retirement:policy',
    displayName: 'Manage retirement policy',
    description:
      'Prepare and independently approve company retirement policy versions',
  },
  {
    name: 'offboarding_settlements:read',
    displayName: 'View offboarding financial items',
    description:
      'Read scoped employee offboarding settlement amounts and records',
  },
  {
    name: 'offboarding_settlements:prepare',
    displayName: 'Prepare offboarding financial items',
    description: 'Create and update scoped draft offboarding settlement items',
  },
  {
    name: 'offboarding_settlements:verify',
    displayName: 'Verify final-settlement readiness',
    description: 'Allow verifying offboarding settlement items',
  },
  {
    name: 'offboarding_settlements:waive',
    displayName: 'Waive an offboarding settlement item',
    description: 'Allow waiving an offboarding settlement item',
  },
  {
    name: 'offboarding_approvals:delegate',
    displayName: 'Delegate assigned offboarding approval',
    description: 'Allow delegating an approval assigned to the current actor',
  },
  {
    name: 'offboarding_approvals:delegate-any',
    displayName: 'Delegate any offboarding approval',
    description: 'Allow HR to delegate any pending offboarding approval',
  },
  {
    name: 'offboarding_letters:read',
    displayName: 'Read generated exit letters',
    description: 'Allow reading generated relieving and service letters',
  },
  {
    name: 'self_service_requests:approve',
    displayName: 'Approve self-service requests',
    description: 'Allow reviewing employee self-service approval requests',
  },
  {
    name: 'self_service_requests:manager_review',
    displayName: 'Review team self-service requests',
    description:
      'Allow line and department managers to review attendance correction and profile update requests from their own team',
  },
  {
    name: 'self_service_requests:final_approve',
    displayName: 'Final-approve self-service requests',
    description:
      'Allow HR to see all attendance correction and profile update requests and give final approval, including before manager review',
  },
  {
    name: 'profile_change_request:view_all',
    displayName: 'View profile change requests',
    description: 'Allow listing profile change requests for HR review',
  },
  {
    name: 'profile_change_request:review',
    displayName: 'Start profile change review',
    description: 'Allow starting review of employee profile change requests',
  },
  {
    name: 'profile_change_request:approve',
    displayName: 'Approve profile changes',
    description: 'Allow approving employee profile change requests',
  },
  {
    name: 'profile_change_request:reject',
    displayName: 'Reject profile changes',
    description: 'Allow rejecting employee profile change requests',
  },
  {
    name: 'profile_change_request:request_correction',
    displayName: 'Request profile change correction',
    description:
      'Allow returning employee profile change requests for correction',
  },
  {
    name: 'profile_change_request:view_audit',
    displayName: 'View profile change audit',
    description:
      'Allow viewing audit history for employee profile change requests',
  },
  {
    name: 'profile_change_request:view_pending_files',
    displayName: 'View pending profile change files',
    description:
      'Allow previewing pending files attached to employee profile change requests',
  },
  {
    name: 'notifications:read',
    displayName: 'Read notifications',
    description: 'Allow viewing notifications in the active company context',
  },
  {
    name: 'notifications:update',
    displayName: 'Update notifications',
    description: 'Allow marking notifications as seen or read',
  },
  {
    name: 'notifications:delete',
    displayName: 'Archive notifications',
    description: 'Allow archiving notifications in the active company context',
  },
  {
    name: 'notifications:send',
    displayName: 'Send notifications',
    description: 'Allow sending test or operational notifications',
  },
  {
    name: 'scheduled_reports:read',
    displayName: 'Read scheduled reports',
    description:
      'Allow viewing scheduled report definitions, templates, and schedules',
  },
  {
    name: 'scheduled_reports:create',
    displayName: 'Create scheduled reports',
    description: 'Allow creating report templates and schedules',
  },
  {
    name: 'scheduled_reports:update',
    displayName: 'Update scheduled reports',
    description: 'Allow updating report templates and schedules',
  },
  {
    name: 'scheduled_reports:delete',
    displayName: 'Delete scheduled reports',
    description: 'Allow deleting report templates and schedules',
  },
  {
    name: 'scheduled_reports:run',
    displayName: 'Run scheduled reports',
    description: 'Allow manually running scheduled reports and test deliveries',
  },
  {
    name: 'scheduled_reports:manage_smtp',
    displayName: 'Manage scheduled report SMTP',
    description:
      'Allow creating, updating, and deleting scheduled-report SMTP configurations',
  },
  {
    name: 'scheduled_reports:test_smtp',
    displayName: 'Test scheduled report SMTP',
    description:
      'Allow validating SMTP configurations before they are saved or activated',
  },
  {
    name: 'scheduled_reports:view_history',
    displayName: 'View scheduled report history',
    description: 'Allow viewing scheduled report execution history',
  },
  {
    name: 'scheduled_reports:download',
    displayName: 'Download generated scheduled reports',
    description:
      'Allow downloading the generated file for a scheduled report execution',
  },
  {
    name: 'hrms_launch_readiness:read',
    displayName: 'Read HRMS launch readiness',
    description: 'Allow viewing the HRMS launch readiness report',
  },
  {
    name: 'probation_policies:read',
    displayName: 'Read probation policies',
    description: 'Allow viewing probation policies',
  },
  {
    name: 'probation_policies:create',
    displayName: 'Create probation policies',
    description: 'Allow creating probation policies',
  },
  {
    name: 'probation_policies:update',
    displayName: 'Update probation policies',
    description: 'Allow updating probation policies',
  },
  {
    name: 'probation_policies:delete',
    displayName: 'Delete probation policies',
    description: 'Allow deleting probation policies',
  },
  {
    name: 'probation_cases:read',
    displayName: 'Read probation cases',
    description: 'Allow viewing probation and confirmation cases',
  },
  {
    name: 'probation_cases:create',
    displayName: 'Create probation cases',
    description: 'Allow manually creating probation cases',
  },
  {
    name: 'probation_cases:update',
    displayName: 'Update probation cases',
    description: 'Allow manually editing probation cases',
  },
  {
    name: 'probation_cases:delete',
    displayName: 'Delete probation cases',
    description: 'Allow cancelling or deleting probation cases',
  },
  {
    name: 'probation_cases:read-team',
    displayName: 'Read authorized team probation cases',
    description:
      'Allow managers to view probation cases for employees they are assigned to review',
  },
  {
    name: 'probation_objectives:create',
    displayName: 'Create probation objectives',
    description: 'Allow adding review objectives to an open probation case',
  },
  {
    name: 'probation_reviews:self-assess',
    displayName: 'Submit own probation self-assessment',
    description:
      'Allow employees to submit their own probation self-assessment',
  },
  {
    name: 'probation_reviews:manager-review',
    displayName: 'Review assigned employee probation',
    description: 'Allow managers to submit probation manager reviews',
  },
  {
    name: 'probation_reviews:manager-review-any',
    displayName: 'Review any authorized employee probation',
    description:
      'Allow reviewing probation cases beyond the direct reporting line, subject to HR access scope',
  },
  {
    name: 'probation_reviews:hr-decision',
    displayName: 'Make final probation decision',
    description:
      'Allow HR to confirm, extend, not-confirm, or recommend termination for a probation case',
  },
  {
    name: 'employee_letters:read',
    displayName: 'View employee letters',
    description: 'View employee letters, templates and their history',
  },
  {
    name: 'employee_letters:create',
    displayName: 'Prepare employee letters',
    description: 'Draft, edit, submit and revise employee letters',
  },
  {
    name: 'employee_letters:approve',
    displayName: 'Approve employee letters',
    description: 'Approve or reject employee letters awaiting approval',
  },
  {
    name: 'employee_letters:issue',
    displayName: 'Issue employee letters',
    description: 'Issue approved employee letters (final PDF, QR code, email)',
  },
  {
    name: 'employee_letters:cancel',
    displayName: 'Cancel employee letters',
    description: 'Cancel employee letters and revoke their verification',
  },
  {
    name: 'letter_templates:manage',
    displayName: 'Manage letter templates',
    description: 'Create, edit and version company letter templates',
  },
  {
    name: 'probation_letters:generate',
    displayName: 'Generate probation and confirmation letters',
    description:
      'Allow generating confirmation, extension, and outcome letters for a probation case',
  },
  {
    name: 'employee_movements:create',
    displayName: 'Create employee movement requests',
    description:
      'Allow creating department, branch, position, grade, manager, and salary movement requests',
  },
  {
    name: 'manager_recommendations:submit',
    displayName: 'Submit team recommendations',
    description:
      'Propose promotion, transfer or disciplinary review for reporting employees',
  },
  {
    name: 'manager_recommendations:review',
    displayName: 'Review manager recommendations',
    description:
      'Review team recommendations within the assigned employee scope',
  },
  {
    name: 'employee_movements:manage-settings',
    displayName: 'Manage movement settings',
    description:
      'Configure movement approval and backdating rules for the active company',
  },
  {
    name: 'employee_movements:read',
    displayName: 'Read employee movement requests',
    description: 'Allow viewing employee movement requests',
  },
  {
    name: 'employee_movements:submit',
    displayName: 'Submit employee movement requests',
    description: 'Allow submitting draft employee movements for approval',
  },
  {
    name: 'employee_movements:approve',
    displayName: 'Approve employee movements',
    description: 'Allow approving, rejecting, or returning employee movements',
  },
  {
    name: 'employee_movements:legal-review',
    displayName: 'Review Employment Change Basis',
    description:
      'Independently validate employment change and compensation evidence',
  },
  {
    name: 'employee_movements:appeal-review',
    displayName: 'Review Employment Change Appeals',
    description: 'Record and resolve confidential employment appeals',
  },
  {
    name: 'employee_movements:appeal-own',
    displayName: 'Appeal Own Employment Movement',
    description: 'Submit an appeal on an eligible movement on your own record',
  },
  {
    name: 'employee_movements:intercompany-review',
    displayName: 'Review Intercompany Transfers',
    description:
      'Initiate and independently review company-to-company employment handoffs',
  },
  {
    name: 'employee_movements:intercompany-finance',
    displayName: 'Reconcile Intercompany Transfers',
    description:
      'Reconcile and confirm company-to-company payroll and liability evidence',
  },
  {
    name: 'employee_movements:salary-primary-override',
    displayName: 'Override primary salary adjustment approval',
    description:
      'Allow an authorized HR reviewer to complete primary approval on a pending salary adjustment',
  },
  {
    name: 'employee_movements:salary-approval-override',
    displayName: 'Override salary adjustment approval',
    description:
      'Complete all remaining salary adjustment approvals, including requests submitted for another employee',
  },
  {
    name: 'employee_movements:finance-approve',
    displayName: 'Approve salary-related movements',
    description:
      'Additional approval permission required for movements that include a salary revision',
  },
  {
    name: 'employee_movements:management-approve',
    displayName: 'Approve senior organizational movements',
    description:
      'Additional approval permission required for promotions and demotions',
  },
  {
    name: 'employee_movements:apply',
    displayName: 'Apply approved employee movements',
    description: 'Allow applying approved or scheduled employee movements',
  },
  {
    name: 'employee_movements:retry',
    displayName: 'Retry failed movement operations',
    description:
      'Allow retrying failed or skipped downstream movement operations',
  },
  {
    name: 'employee_movements:cancel',
    displayName: 'Cancel employee movements',
    description: 'Allow cancelling an employee movement before it is applied',
  },
  {
    name: 'employee_movements:backdate',
    displayName: 'Create backdated employee movements',
    description:
      'Allow creating an employee movement with an effective date in the past',
  },
  {
    name: 'employee_movements:generate-letter',
    displayName: 'Generate employee movement letters',
    description: 'Allow generating letters/documents for an employee movement',
  },
  {
    name: 'employee_compensation:read',
    displayName: 'Read employee compensation history',
    description: 'Allow viewing employee compensation version history',
  },
  {
    name: 'employee_salary:read',
    displayName: 'View employee salaries',
    description:
      "Allow viewing any employee's salary, salary breakdown, compensation history and salary structures",
  },
  {
    name: 'employee_salary:assign',
    displayName: 'Assign starting salaries',
    description:
      'Allow proposing a starting salary for an employee; a different assigned approver must approve it',
  },
  {
    name: 'employee_positions:correct-history',
    displayName: 'Correct employee position history',
    description:
      'Allow direct creation, modification, or ending of primary position assignments outside the movement workflow, for authorized administrative corrections only',
  },
  {
    name: 'employee_movements:read-own',
    displayName: 'Read own employee movements',
    description: 'Allow an employee to view their own movement requests',
  },
  {
    name: 'employee_movements:acknowledge-own',
    displayName: 'Acknowledge own employee movement',
    description:
      'Allow an employee to acknowledge a completed movement affecting them',
  },
  {
    name: 'work_activities:self-service-read',
    displayName: 'Read own work activities',
    description:
      'Allow employees to view their own daily activities and activity reports',
  },
  {
    name: 'work_activities:self-service-update',
    displayName: 'Update own work activities',
    description:
      'Allow employees to create and submit their own daily activity reports',
  },
  {
    name: 'field_visits:self-service-read',
    displayName: 'Read own field visits',
    description:
      'Allow employees to view their own field visit plans, visits, and follow-ups',
  },
  {
    name: 'field_visits:self-service-update',
    displayName: 'Update own field visits',
    description:
      'Allow employees to manage their own field visit plans, check-ins, evidence, and expenses',
  },
  {
    name: 'work_activities:manager-read',
    displayName: 'Read team work activities',
    description:
      'Allow managers to view team daily activity reports and dashboards',
  },
  {
    name: 'work_activities:manager-review',
    displayName: 'Review team work activities',
    description:
      'Allow managers to approve, return, or reject daily activity reports',
  },
  {
    name: 'field_visits:manager-read',
    displayName: 'Read team field visits',
    description:
      'Allow managers to view team field visit plans, visits, and dashboards',
  },
  {
    name: 'field_visits:manager-review',
    displayName: 'Review team field visits',
    description:
      'Allow managers to review field visits, opportunities, and visit expenses',
  },
  {
    name: 'work_activities:config',
    displayName: 'Configure work activities',
    description: 'Allow HR to manage activity categories and activity policies',
  },
  {
    name: 'field_visits:config',
    displayName: 'Configure field visits',
    description: 'Allow HR to manage field party references and visit policies',
  },
  {
    name: 'work_activities:hr-read',
    displayName: 'Read work activity summaries',
    description:
      'Allow HR to view company work-activity reports, dashboards, and exceptions',
  },
  {
    name: 'field_visits:hr-read',
    displayName: 'Read field visit summaries',
    description:
      'Allow HR to view company field-visit reports, dashboards, and exceptions',
  },
  {
    name: 'field_locations:read',
    displayName: 'Read field locations',
    description:
      'Allow authorized users to view approved field-visit map locations',
  },
  {
    name: 'field_locations:export',
    displayName: 'Export field locations',
    description:
      'Allow authorized users to export approved field-visit map locations',
  },
  {
    name: 'location_privacy:manage',
    displayName: 'Manage location privacy notices',
    description:
      'Publish approved company location privacy notices and review employee acknowledgement records',
  },
  {
    name: 'payroll:config',
    displayName: 'Configure payroll',
    description:
      'Allow managing payroll components, structures, calendars, and statutory rules',
  },
  {
    name: 'payroll:config-read',
    displayName: 'Read payroll configuration',
    description:
      'Allow viewing payroll components, structures, calendars, and statutory rules',
  },
  {
    name: 'payroll:setup-approve',
    displayName: 'Approve payroll setup changes',
    description:
      'Approve payroll setup changes across the company, including changes you prepared or submitted',
  },
  {
    name: 'payroll:statutory-approve',
    displayName: 'Approve statutory payroll rules',
    description:
      'Allow authorized Finance approvers to approve sourced statutory payroll rule versions',
  },
  {
    name: 'payroll:structure-approve',
    displayName: 'Approve salary structures',
    description:
      'Allow independently approving submitted salary structure versions',
  },
  {
    name: 'payroll:activate',
    displayName: 'Activate payroll',
    description:
      'Allow validating and activating employee payroll enrollments and opening payroll periods',
  },
  {
    name: 'payroll:profiles',
    displayName: 'Manage payroll profiles',
    description:
      'Allow managing employee payroll, statutory, and payment profiles',
  },
  {
    name: 'payroll:profiles-read',
    displayName: 'Read payroll profiles',
    description: 'Allow viewing masked employee payroll profiles',
  },
  {
    name: 'payroll:salary-approve',
    displayName: 'Approve starting salaries',
    description:
      'Allow independently reviewing and approving assigned starting salaries',
  },
  {
    name: 'payroll:periods',
    displayName: 'Manage payroll periods',
    description: 'Allow generating and managing payroll calendar periods',
  },
  {
    name: 'payroll:periods-read',
    displayName: 'Read payroll periods',
    description: 'Allow viewing payroll periods',
  },
  {
    name: 'payroll:inputs',
    displayName: 'Manage payroll inputs',
    description:
      'Allow creating payroll adjustments, reimbursements, deductions, and other inputs',
  },
  {
    name: 'payroll:exit-settlement-read',
    displayName: 'Read final settlements',
    description:
      'View final settlement calculations, payment evidence and statements in the assigned employee scope',
  },
  {
    name: 'payroll:exit-settlement-prepare',
    displayName: 'Prepare final settlements',
    description: 'Prepare and submit a dated employee final settlement',
  },
  {
    name: 'payroll:exit-settlement-approve',
    displayName: 'Approve final settlements',
    description:
      'Approve, reject or release an unpaid final settlement for recalculation',
  },
  {
    name: 'payroll:exit-settlement-pay',
    displayName: 'Reconcile final settlement payments',
    description:
      'Record evidence, failures and reversals for approved final settlements',
  },
  {
    name: 'payroll:exit-settlement-policy',
    displayName: 'Manage final settlement policies',
    description:
      'Prepare and independently approve effective-dated final settlement policy versions',
  },
  {
    name: 'payroll:arrears-read',
    displayName: 'View payroll arrears',
    description: 'View scoped arrears and settlement history',
  },
  {
    name: 'payroll:arrears-prepare',
    displayName: 'Prepare payroll arrears',
    description: 'Raise and submit scoped employee arrears',
  },
  {
    name: 'payroll:arrears-approve',
    displayName: 'Approve payroll arrears',
    description: 'Independently approve and schedule scoped employee arrears',
  },
  {
    name: 'payroll:arrears-generate',
    displayName: 'Generate payroll arrears',
    description:
      'Compare approved employee compensation with historical payroll',
  },
  {
    name: 'payroll:deductions-read',
    displayName: 'View employee deductions',
    description: 'Read scoped employee deduction cases and balances',
  },
  {
    name: 'payroll:deductions-prepare',
    displayName: 'Prepare employee deductions',
    description:
      'Prepare and submit scoped employee deduction cases and policy drafts',
  },
  {
    name: 'payroll:deductions-approve',
    displayName: 'Approve employee deductions',
    description:
      'Independently approve or suspend scoped deduction cases and policy versions',
  },
  {
    name: 'payroll:deductions-adjust',
    displayName: 'Adjust employee deductions',
    description:
      'Authorize waivers of uncollected amounts without changing locked payroll',
  },
  {
    name: 'payroll:inputs-read',
    displayName: 'Read payroll inputs',
    description: 'Allow viewing payroll inputs',
  },
  {
    name: 'payroll:inputs-approve',
    displayName: 'Approve payroll inputs',
    description: 'Allow approving payroll inputs before calculation',
  },
  {
    name: 'payroll:runs',
    displayName: 'Create payroll runs',
    description:
      'Allow creating regular, supplementary, off-cycle, reversal, and final-settlement runs',
  },
  {
    name: 'payroll:runs-read',
    displayName: 'Read payroll runs',
    description: 'Allow viewing payroll runs and employee payroll results',
  },
  {
    name: 'payroll:runs-process',
    displayName: 'Process payroll runs',
    description: 'Allow calculating payroll runs',
  },
  {
    name: 'payroll:runs-approve',
    displayName: 'Approve payroll runs',
    description:
      'Allow HR, Finance, or management approval of calculated payroll',
  },
  {
    name: 'payroll:runs-review',
    displayName: 'Review payroll runs',
    description:
      'Review a calculated payroll run when assigned its review stage',
  },
  {
    name: 'payroll:workflow-manage',
    displayName: 'Manage internal payroll workflow',
    description:
      'Configure payroll delegation and complete internal payroll operations after required stages are resolved',
  },
  {
    name: 'payroll:workflow-override',
    displayName: 'Override a payroll workflow stage',
    description:
      'Bypass an assigned payroll review or approval with a recorded reason',
  },
  {
    name: 'payroll:runs-lock',
    displayName: 'Lock payroll runs',
    description: 'Allow locking approved payroll runs',
  },
  {
    name: 'payroll:runs-cancel',
    displayName: 'Cancel payroll runs',
    description:
      'Cancel payroll runs that have no financial effects yet (before lock)',
  },
  {
    name: 'payroll:runs-reverse',
    displayName: 'Reverse payroll runs',
    description:
      'Reverse locked or paid payroll runs through compensating entries',
  },
  {
    name: 'payroll:payments-confirm',
    displayName: 'Confirm payroll payments',
    description: 'Confirm salary payments for a payroll run',
  },
  {
    name: 'payroll:runs-close',
    displayName: 'Close payroll runs',
    description: 'Close a paid payroll run and its period',
  },
  {
    name: 'payroll:recoveries-manage',
    displayName: 'Manage payroll overpayment recoveries',
    description:
      'Raise overpayment recoveries, record refunds and cancel recoveries',
  },
  {
    name: 'payroll:recoveries-approve',
    displayName: 'Approve payroll overpayment recoveries',
    description:
      'Approve or reject overpayment recoveries independently of the requester',
  },
  {
    name: 'payroll:payslips',
    displayName: 'Generate payslips',
    description: 'Allow generating payslips from locked payroll',
  },
  {
    name: 'payroll:payslips-read',
    displayName: 'Read payslips',
    description: 'Allow viewing generated company payslips',
  },
  {
    name: 'payroll:payslips-self',
    displayName: 'Read own payslips',
    description: 'Allow employees to view their own payslips',
  },
  {
    name: 'payroll:banking',
    displayName: 'Generate payroll bank files',
    description:
      'Allow generating and downloading payroll bank transfer batches',
  },
  {
    name: 'payroll:accounting',
    displayName: 'Generate payroll journals',
    description: 'Allow generating payroll accounting journal batches',
  },
  {
    name: 'payroll:ob-prepare',
    displayName: 'Prepare payroll opening balances',
    description: 'Enter, import and submit opening balances',
  },
  {
    name: 'payroll:ob-review',
    displayName: 'Review payroll opening balances',
    description: 'Review opening balances and enter reconciliation evidence',
  },
  {
    name: 'payroll:ob-approve',
    displayName: 'Approve payroll opening balances',
    description: 'Independently lock and reverse opening balances',
  },
  {
    name: 'payroll:reports',
    displayName: 'View payroll reports',
    description:
      'Allow viewing payroll dashboards, variance, and statutory reports',
  },
  {
    name: 'payroll:final-settlements',
    displayName: 'Prepare payroll final settlements',
    description:
      'Allow calculating, submitting, reconciling and closing final settlements',
  },
  {
    name: 'overtime_requests:hr-review',
    displayName: 'Review overtime requests',
    description: 'Allow reviewing overtime requests after the manager decision',
  },
  {
    name: 'payroll:final-settlements-approve',
    displayName: 'Approve payroll final settlements',
    description: 'Allow reviewing and deciding submitted final settlements',
  },
  {
    name: 'employee_finance:products',
    displayName: 'Manage employee finance products',
    description: 'Allow configuring staff loan and salary advance products',
  },
  {
    name: 'employee_finance:products-read',
    displayName: 'Read employee finance products',
    description: 'Allow viewing staff loan and salary advance products',
  },
  {
    name: 'employee_finance:applications-self',
    displayName: 'Manage own employee finance applications',
    description:
      'Allow employees to apply for and track staff loans and salary advances',
  },
  {
    name: 'employee_finance:applications-read',
    displayName: 'Read employee finance applications',
    description:
      'Allow viewing employee finance applications and eligibility results',
  },
  {
    name: 'employee_finance:applications-manager-review',
    displayName: 'Review employee finance applications',
    description:
      'Allow managers to recommend staff loan and salary advance applications',
  },
  {
    name: 'employee_finance:applications-hr-approve',
    displayName: 'HR approve employee finance applications',
    description:
      'Allow HR to approve staff loan and salary advance applications',
  },
  {
    name: 'employee_finance:applications-finance-approve',
    displayName: 'Finance approve employee finance applications',
    description:
      'Allow Finance to approve staff loan and salary advance applications',
  },
  {
    name: 'employee_finance:accounts-read',
    displayName: 'Read employee finance accounts',
    description: 'Allow viewing staff loan and salary advance accounts',
  },
  {
    name: 'employee_finance:disbursements',
    displayName: 'Manage employee finance disbursements',
    description:
      'Allow creating and confirming staff loan and salary advance disbursements',
  },
  {
    name: 'employee_finance:disbursements-approve',
    displayName: 'Approve employee finance disbursements',
    description: 'Allow approving staff loan and salary advance disbursements',
  },
  {
    name: 'employee_finance:repayments',
    displayName: 'Manage employee finance repayments',
    description:
      'Allow recording direct and additional staff loan or salary advance repayments',
  },
  {
    name: 'employee_finance:repayments-approve',
    displayName: 'Approve employee finance repayments',
    description: 'Allow approving and posting employee finance repayments',
  },
  {
    name: 'employee_finance:payroll',
    displayName: 'Manage employee finance payroll instructions',
    description:
      'Allow generating payroll deductions for staff loans and salary advances',
  },
  {
    name: 'employee_finance:settlements',
    displayName: 'Manage employee finance settlements',
    description:
      'Allow deferments, reschedules, settlement quotes, and exit recoveries',
  },
  {
    name: 'employee_finance:reports',
    displayName: 'View employee finance reports',
    description: 'Allow viewing staff loan and salary advance dashboards',
  },
  {
    name: 'employee_finance:reconciliation',
    displayName: 'Run employee finance reconciliation',
    description:
      'Allow reconciling staff loan and salary advance ledgers and payroll instructions',
  },
  {
    name: 'employee_finance:applications-management-approve',
    displayName: 'Management approve employee finance applications',
    description:
      'Allow management to approve staff loan and salary advance applications above configured thresholds',
  },
  {
    name: 'employee_finance:delegations',
    displayName: 'Delegate employee finance approvals',
    description:
      'Allow approvers to delegate their staff loan approvals while absent',
  },
  {
    name: 'employee_finance:templates',
    displayName: 'Manage employee finance letter templates',
    description: 'Allow editing staff loan sanction letter templates',
  },
  {
    name: 'employee_finance:adjustments',
    displayName: 'Request employee finance adjustments',
    description:
      'Allow requesting staff loan penalties, waivers, and write-offs',
  },
  {
    name: 'employee_finance:adjustments-approve',
    displayName: 'Approve employee finance adjustments',
    description:
      'Allow approving staff loan penalties, waivers, and write-offs',
  },
  {
    name: 'employee_finance:integrations',
    displayName: 'Manage employee finance bank and ERP integrations',
    description:
      'Allow configuring bank and ERP connections, exporting journals and payment files, and retrying failed transmissions',
  },
  {
    name: 'employee_finance:migration',
    displayName: 'Migrate existing staff loans',
    description:
      'Allow importing staff loans from the previous system and signing off migrated balances',
  },
  {
    name: 'employee_finance:settlements-approve',
    displayName: 'Approve employee finance servicing requests',
    description:
      'Allow approving staff loan deferments, reschedules, and early settlements',
  },
  {
    name: 'reports:read',
    displayName: 'View reports and analytics',
    description: 'Allow opening the central Reports & Analytics module',
  },
  {
    name: 'employee_reports:read',
    displayName: 'View employee reports',
    description: 'Allow viewing employee lifecycle and master data reports',
  },
  {
    name: 'attendance_reports:read',
    displayName: 'View attendance reports',
    description: 'Allow viewing attendance reports and exceptions',
  },
  {
    name: 'leave_reports:read',
    displayName: 'View leave reports',
    description: 'Allow viewing leave balance, availed, and approval reports',
  },
  {
    name: 'leave_reports:export',
    displayName: 'Export Leave Reports',
    description: 'Export scoped leave registers and reports',
  },
  {
    name: 'field_reports:read',
    displayName: 'View field staff reports',
    description:
      'Allow viewing field visit, location, and productivity reports',
  },
  {
    name: 'activity_reports:read',
    displayName: 'View activity reports',
    description: 'Allow viewing daily activity and review reports',
  },
  {
    name: 'payroll_reports:read',
    displayName: 'View payroll reports',
    description: 'Allow viewing confidential payroll reports',
  },
  {
    name: 'loan_reports:read',
    displayName: 'View staff loan reports',
    description: 'Allow viewing staff loan and employee finance reports',
  },
  {
    name: 'reports:export',
    displayName: 'Export reports',
    description: 'Allow exporting reports to CSV, Excel, PDF, and print views',
  },
  {
    name: 'custom_reports:create',
    displayName: 'Create custom reports',
    description: 'Allow creating custom report configurations',
  },
  {
    name: 'custom_reports:manage',
    displayName: 'Manage custom reports',
    description: 'Allow updating and archiving saved custom reports',
  },
  {
    name: 'analytics:sources-read',
    displayName: 'View analytics sources',
    description:
      'Allow viewing registered transactional sources available to analytics',
  },
  {
    name: 'analytics:datasets-read',
    displayName: 'View analytics datasets',
    description: 'Allow viewing analytics dataset catalog and freshness status',
  },
  {
    name: 'analytics:metrics-read',
    displayName: 'View analytics metrics',
    description: 'Allow viewing governed metric definitions and versions',
  },
  {
    name: 'analytics:refresh',
    displayName: 'Refresh analytics snapshots',
    description:
      'Allow manually refreshing analytics dimensions, facts, and aggregates',
  },
  {
    name: 'analytics:dashboards-hr',
    displayName: 'View HR analytics dashboard',
    description:
      'Allow viewing HR workforce, attendance, leave, payroll, and finance intelligence',
  },
  {
    name: 'analytics:dashboards-management',
    displayName: 'View management analytics dashboard',
    description:
      'Allow viewing executive management intelligence and risk indicators',
  },
  {
    name: 'analytics:dashboards-manager',
    displayName: 'View manager analytics dashboard',
    description: 'Allow managers to view scoped team analytics',
  },
  {
    name: 'analytics:dashboards-sales-field',
    displayName: 'View sales and field analytics dashboard',
    description: 'Allow viewing field activity and visit analytics',
  },
  {
    name: 'analytics:reports',
    displayName: 'Run analytics reports',
    description: 'Allow running governed custom analytics reports',
  },
  {
    name: 'analytics:exports',
    displayName: 'Export analytics reports',
    description:
      'Allow exporting governed analytics reports with retention controls',
  },
  {
    name: 'analytics:statutory-reports',
    displayName: 'Generate statutory reports',
    description:
      'Allow generating statutory and compliance reports from locked payroll data',
  },
  {
    name: 'analytics:reconciliation',
    displayName: 'Run analytics reconciliation',
    description:
      'Allow reconciling analytics facts against payroll and employee finance sources',
  },
  {
    name: 'analytics:audit-read',
    displayName: 'View analytics audit logs',
    description:
      'Allow viewing sensitive analytics access and export audit trails',
  },
  {
    name: 'analytics:sensitive',
    displayName: 'View sensitive analytics',
    description:
      'Allow viewing highly restricted analytics values where policy permits',
  },
  {
    name: 'analytics:location',
    displayName: 'View analytics location data',
    description:
      'Allow viewing analytics derived from field location and visit data',
  },
  {
    name: 'access_review:read',
    displayName: 'Review access',
    description:
      'See who can perform an action on an employee and through which role, and list role combinations that break segregation of duties',
  },
];
