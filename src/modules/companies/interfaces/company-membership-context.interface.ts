import type { AccessGrant } from '../../../common/interfaces/authenticated-user.interface';
import { CompanyModules } from '../../../common/utils/company-modules.util';
import type { RoleConflict } from '../role-conflicts';

export interface CompanySummary {
  companyId: number;
  companyName: string;
  companySlug: string;
  membershipId: number;
  employeeId: number | null;
  employeeNo: string | null;
  isDefault: boolean;
  modules: CompanyModules;
  roles: string[];
  systemRoles?: string[];
  permissions: string[];
  /** Per-assignment permissions and reach (expired assignments excluded). */
  grants?: AccessGrant[];
}

export interface CompanyMembershipContext extends CompanySummary {
  status: string;
  segregation_warnings?: RoleConflict[];
}
