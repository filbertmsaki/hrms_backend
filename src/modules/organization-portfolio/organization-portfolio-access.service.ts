import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../common/authorization/company-action-authorization';
import { PAYROLL_RUN_EXPORT } from '../../common/authorization/company-action-policy';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { CompaniesService } from '../companies/companies.service';
import { OrganizationsService } from '../companies/organizations.service';
import type { PortfolioKind } from './organization-portfolio.dto';

export const financeReportGrants = [
  ['analytics:reports'],
  ['analytics:exports'],
  ['payroll:runs-read'],
  [PAYROLL_RUN_EXPORT],
];
type Dataset = PortfolioKind | 'IMPORT';
type Operation = 'preview' | 'schedule' | 'receive';

export function requirePortfolioIds(ids: number[]) {
  if (
    !ids.length ||
    ids.length > 100 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !Number.isInteger(id) || id < 1 || id > 2_147_483_647)
  ) {
    throw new BadRequestException('Select 1 to 100 distinct company IDs.');
  }
  return ids;
}

@Injectable()
export class OrganizationPortfolioAccess {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly companies: CompaniesService,
  ) {}

  async require(
    manager: EntityManager,
    organizationId: number,
    actor: AuthenticatedUser,
    ids: number[],
    dataset: Dataset,
    operation: Operation = 'preview',
  ) {
    requirePortfolioIds(ids);
    const purpose =
      dataset === 'WORKFORCE' ? 'workforce-reporting' : 'central-hr';
    await this.organizations.authorize(actor, organizationId, purpose, manager);
    const roster = await this.organizations.listCompanies(
      actor,
      organizationId,
      manager,
      purpose,
    );
    if (ids.some((id) => !roster.some((company) => company.id === id))) {
      throw new ForbiddenException(
        'One or more companies are outside your current organization access.',
      );
    }
    const local = await this.memberships(manager, actor, ids);
    if (dataset === 'PAYROLL') {
      const approved = await manager.query<{ company_id: number }[]>(
        `SELECT company_id FROM organization_payroll_report_approvals
         WHERE organization_id = $1 AND company_id = ANY($2::int[]) AND active`,
        [organizationId, ids],
      );
      if (approved.length !== ids.length)
        throw new ForbiddenException(
          'Finance approval is required for every selected company.',
        );
    }

    for (const id of ids) this.requireLocal(local.get(id), dataset, operation);
    return local;
  }

  async memberships(
    manager: EntityManager,
    actor: AuthenticatedUser,
    ids: number[],
  ) {
    const memberships = await this.companies.listUserCompanies(
      actor.id,
      manager,
      ids,
    );
    return new Map(
      memberships.map((membership) => {
        const companyActor: AuthenticatedUser = {
          ...actor,
          scope: 'company',
          companyId: membership.companyId,
          companyName: membership.companyName,
          companySlug: membership.companySlug,
          companyMembershipId: membership.membershipId,
          companyModules: membership.modules,
          employeeId: membership.employeeId ?? undefined,
          employeeNo: membership.employeeNo ?? undefined,
          grants: membership.grants,
          roles: membership.roles,
          systemRoles: membership.systemRoles,
          permissions: membership.permissions,
          scopeOverrides: undefined,
          narrowedFor: undefined,
          permissionScopeGroups: undefined,
        };
        return [membership.companyId, companyActor] as const;
      }),
    );
  }

  requireLocal(
    actor: AuthenticatedUser | undefined,
    dataset: Dataset,
    operation: Operation,
  ) {
    const features = actor?.companyModules?.features;
    if (
      operation !== 'preview' &&
      (features?.['scheduled-reporting'] === false ||
        features?.['scheduled-reporting.scheduled-reporting'] === false)
    ) {
      throw new ForbiddenException(
        'Scheduled reporting is disabled for a selected company.',
      );
    }
    if (
      dataset === 'PAYROLL' &&
      (features?.payroll === false ||
        features?.insights === false ||
        features?.['insights.analytics'] === false)
    ) {
      throw new ForbiddenException(
        'Payroll reporting is disabled for a selected company.',
      );
    }
    const requirements: string[][] = [];
    if (dataset === 'PAYROLL') requirements.push(...financeReportGrants);
    if (dataset === 'IMPORT') requirements.push(['employee_import:preview']);
    if (operation === 'schedule') requirements.push(['scheduled_reports:run']);
    if (operation === 'receive')
      requirements.push(['scheduled_reports:download']);
    if (requirements.length)
      companyPermissionDecision(actor, requirements, 'company');
  }

  async activeAccount(
    manager: EntityManager,
    id: number,
  ): Promise<AuthenticatedUser> {
    const [user] = await manager.query<{ email: string }[]>(
      `SELECT email FROM users WHERE id = $1 AND status = 'active' AND user_type = 'COMPANY_USER'`,
      [id],
    );
    if (!user)
      throw new ForbiddenException(
        'The designated report account is no longer available.',
      );
    return {
      id,
      email: user.email,
      scope: 'company',
      userType: 'COMPANY_USER',
      roles: [],
      permissions: [],
    };
  }
}
