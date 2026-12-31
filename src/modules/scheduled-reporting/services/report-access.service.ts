import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { companyPermissionDecision } from '../../../common/authorization/company-action-authorization';
import { PAYROLL_RUN_EXPORT } from '../../../common/authorization/company-action-policy';
import { resolveCompanyModules } from '../../../common/utils/company-modules.util';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { PAYROLL_REGISTER } from '../../analytics/services/payroll-reporting-period';
import { companyMembershipAccess } from '../../companies/company-membership-access';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { ReportDefinition } from '../entities/report-definition.entity';
import {
  ReportRegistryService,
  type RegisteredReportDefinition,
} from './report-registry.service';

type ReportOperation =
  | 'run'
  | 'read'
  | 'download'
  | 'view_history'
  | 'create'
  | 'update'
  | 'delete'
  | 'manage_smtp';

export function authorizeRegisteredReport(
  actor: AuthenticatedUser,
  definition: RegisteredReportDefinition,
  operation: ReportOperation,
) {
  const features = actor.companyModules?.features;
  if (
    features?.['scheduled-reporting'] === false ||
    features?.['scheduled-reporting.scheduled-reporting'] === false
  ) {
    throw new ForbiddenException(
      'Scheduled reporting is disabled for the active company',
    );
  }
  const permissions = [
    ['scheduled_reports:' + operation],
    definition.requiredPermissions,
  ];
  if (definition.generatorService === 'OperationalAnalyticsReportRunner') {
    if (
      features?.insights === false ||
      features?.['insights.analytics'] === false
    ) {
      throw new ForbiddenException(
        'Analytics is disabled for the active company',
      );
    }
    permissions.push(['analytics:reports'], ['analytics:exports']);
    if (definition.reportCode === PAYROLL_REGISTER) {
      permissions.push([PAYROLL_RUN_EXPORT]);
    }
  }
  return companyPermissionDecision(actor, permissions, 'company');
}

@Injectable()
export class ReportAccessService {
  constructor(
    @InjectRepository(ReportDefinition)
    private readonly definitions: Repository<ReportDefinition>,
    @InjectRepository(CompanyUser)
    private readonly memberships: Repository<CompanyUser>,
    @Inject(ReportRegistryService)
    private readonly registry: Pick<ReportRegistryService, 'require'>,
  ) {}

  async requireDefinition(id: number | null | undefined) {
    if (!id) throw new ForbiddenException('The report has no recorded dataset');
    const definition = await this.definitions.findOneBy({ id, isActive: true });
    if (!definition) throw new NotFoundException('Report definition not found');
    return definition;
  }

  requireActor(
    actor: AuthenticatedUser,
    code: string,
    operation: ReportOperation,
  ) {
    return authorizeRegisteredReport(
      actor,
      this.registry.require(code),
      operation,
    );
  }

  async requireMember(
    companyId: number,
    membershipId: number | null | undefined,
    code: string,
    operation: ReportOperation = 'run',
  ) {
    if (!membershipId)
      throw new ForbiddenException(
        'The report needs an authorized company owner',
      );
    const membership = await this.memberships.findOne({
      where: {
        id: membershipId,
        company_id: companyId,
        status: 'active',
        company: { status: 'active' },
        user: { status: 'active' },
      },
      relations: {
        company: true,
        user: true,
        role_assignments: { role: { permissions: true } },
        permission_assignments: { permission: true },
        permission_denies: { permission: true },
      },
    });
    if (!membership)
      throw new ForbiddenException('The report owner is no longer active');
    return this.requireActor(this.actor(membership), code, operation);
  }

  /**
   * Finds a member who may run the report, for system-created schedules that
   * have no owner. Every candidate still passes the normal access check.
   */
  async findAuthorizedMemberId(companyId: number, code: string) {
    const candidates = await this.memberships
      .createQueryBuilder('member')
      .select('member.id', 'id')
      .distinct(true)
      .leftJoin('member.role_assignments', 'roleAssignment')
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .leftJoin('member.permission_assignments', 'directAssignment')
      .leftJoin('directAssignment.permission', 'directPermission')
      .where('member.company_id = :companyId AND member.status = :active', {
        companyId,
        active: 'active',
      })
      .andWhere(
        '(rolePermission.name = :permission OR directPermission.name = :permission)',
        { permission: 'scheduled_reports:run' },
      )
      .orderBy('member.id', 'ASC')
      .getRawMany<{ id: number }>();
    for (const { id } of candidates) {
      try {
        await this.requireMember(companyId, id, code);
        return id;
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }
    }
    return null;
  }

  async eligibleRecipientAddresses(
    companyId: number,
    emails: string[],
    code: string,
  ) {
    if (!emails.length) return new Set<string>();
    const members = await this.memberships
      .createQueryBuilder('member')
      .innerJoinAndSelect(
        'member.user',
        'account',
        'account.status = :active AND account.is_email_verified',
      )
      .innerJoinAndSelect(
        'member.company',
        'company',
        'company.status = :active',
      )
      .leftJoinAndSelect('member.role_assignments', 'roleAssignment')
      .leftJoinAndSelect('roleAssignment.role', 'role')
      .leftJoinAndSelect('role.permissions', 'rolePermission')
      .leftJoinAndSelect('member.permission_assignments', 'directAssignment')
      .leftJoinAndSelect('directAssignment.permission', 'directPermission')
      .leftJoinAndSelect('member.permission_denies', 'deny')
      .leftJoinAndSelect('deny.permission', 'deniedPermission')
      .where('member.company_id = :companyId AND member.status = :active', {
        companyId,
        active: 'active',
      })
      .andWhere('LOWER(account.email) IN (:...emails)', {
        emails: emails.map((email) => email.toLowerCase()),
      })
      .getMany();
    const allowed = new Set<string>();
    for (const member of members) {
      try {
        this.requireActor(this.actor(member), code, 'download');
        allowed.add(member.user.email.toLowerCase());
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }
    }
    return allowed;
  }

  private actor(membership: CompanyUser): AuthenticatedUser {
    return {
      id: membership.user_id,
      email: membership.user.email,
      userType: 'COMPANY_USER',
      scope: 'company',
      companyId: membership.company_id,
      companyMembershipId: membership.id,
      companyModules: resolveCompanyModules(membership.company.metadata),
      ...companyMembershipAccess(membership),
    };
  }
}
