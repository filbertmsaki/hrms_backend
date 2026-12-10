import { SetMetadata } from '@nestjs/common';

export const COMPANY_ACTION_POLICY = Symbol('company-action-policy');
export const COMPANY_WIDE_PERMISSIONS = Symbol('company-wide-permissions');

export const PAYROLL_RUN_EXPORT = 'payroll:runs-export';
export const SALARY_APPROVER_MANAGE = 'company_users:manage-salary-approvers';
export const RECRUITMENT_FINANCE_REVIEW = 'recruitment:finance-review';

export const COMPANY_ACTION_POLICIES = {
  'payroll.run.export': {
    permissions: ['payroll:runs-read', PAYROLL_RUN_EXPORT],
    reach: 'company',
  },
  'payroll.salary-approver.manage': {
    permissions: [SALARY_APPROVER_MANAGE],
    reach: 'company',
  },
  'analytics.operational-report.export': {
    permissions: ['analytics:reports', 'analytics:exports'],
    reach: 'employee',
  },
  'recruitment.finance-review': {
    permissions: [RECRUITMENT_FINANCE_REVIEW],
    reach: 'company',
  },
} as const;

export type CompanyAction = keyof typeof COMPANY_ACTION_POLICIES;

export const AuthorizeCompanyAction = (action: CompanyAction) =>
  SetMetadata(COMPANY_ACTION_POLICY, action);

export const RequireCompanyWidePermissions = (required = true) =>
  SetMetadata(COMPANY_WIDE_PERMISSIONS, required);
