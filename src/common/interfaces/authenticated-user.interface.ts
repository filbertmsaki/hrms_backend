import { CompanyModules } from '../utils/company-modules.util';

export type AuthScope = 'platform' | 'company';
export type UserType = 'OWNER' | 'COMPANY_USER';
export type DashboardType = 'admin' | 'employee';

export interface AuthenticatedUser {
  id: number;
  email: string;
  scope: AuthScope;
  userType: UserType;
  sessionId?: string;
  companyContextVersion?: number;
  dashboardType?: DashboardType;
  companyId?: number;
  companyName?: string;
  companySlug?: string;
  companyMembershipId?: number;
  companyModules?: CompanyModules;
  employeeId?: number;
  employeeNo?: string;
  requiresPasswordChange?: boolean;
  forceTwoFactor?: boolean;
  twoFactorVerified?: boolean;
  roles: string[];
  systemRoles?: string[];
  permissions: string[];
  /** One entry per active role assignment (company scope only). */
  grants?: AccessGrant[];
  /** Explicit branch/department ids from narrowed grants; see access-grants.util. */
  scopeOverrides?: {
    branchIds?: number[];
    departmentIds?: number[];
  };
  /** Set when the actor was narrowed to the grants carrying these permissions. */
  narrowedFor?: string[];
  /** For scoped queries, every group must grant access to the same record. */
  permissionScopeGroups?: AccessGrant[][];
}

export interface AccessGrant {
  role: string | null;
  /** Non-scope permissions this grant provides (expanded). */
  permissions: string[];
  scopes: Array<
    'self' | 'direct_reports' | 'team' | 'department' | 'branch' | 'company'
  >;
  branchIds: number[] | null;
  departmentIds: number[] | null;
}
