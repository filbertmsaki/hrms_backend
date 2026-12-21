import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { CompaniesService } from '../../companies/companies.service';
import { EngagementService } from '../engagement/engagement.service';
import type {
  KpiReportDocument,
  KpiReportSection,
} from '../kpi/kpi-report.service';
import { HrAccessService } from '../shared/hr-access.service';
import { normalizeDateInput } from '../shared/hr.utils';
import { TrainingService } from '../training/training.service';
import {
  recognitionOverview,
  rewardsOverview,
  trainingOverview,
} from './development-activity';
import {
  developmentPermissions,
  type DevelopmentArea,
  type DevelopmentOverviewDto,
} from './development-overview.dto';
import { appraisalOverview, kpiOverview } from './development-performance';
import { actorForCompany } from './group-templates.service';

const trainingRead = [
  'training:manage',
  'training:approve',
  'training:verify',
  'training:certify',
  'training:export',
];
const statuses: Record<Exclude<DevelopmentArea, 'all'>, string[]> = {
  kpi: ['active', 'inactive', 'completed', 'overdue'],
  performance: [
    'self_draft',
    'self_submitted',
    'self_returned',
    'manager_draft',
    'manager_submitted',
    'hr_reviewed',
    'approved',
    'finalized',
  ],
  recognition: [
    'DRAFT',
    'SUBMITTED',
    'REVIEWED',
    'APPROVED',
    'PUBLISHED',
    'REJECTED',
    'CANCELLED',
  ],
  rewards: [
    'DRAFT',
    'SUBMITTED',
    'REVIEWED',
    'APPROVED',
    'REJECTED',
    'SCHEDULED',
    'DELIVERED',
    'CANCELLED',
  ],
  training: [
    'DRAFT',
    'PENDING_APPROVAL',
    'SCHEDULED',
    'COMPLETED',
    'CANCELLED',
  ],
};

@Injectable()
export class DevelopmentOverviewService {
  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly access: HrAccessService,
    private readonly engagement: EngagementService,
    private readonly training: TrainingService,
  ) {}

  private has(actor: AuthenticatedUser, permission: string) {
    return hasPermission(actor.permissions, permission);
  }
  private companyPermission(actor: AuthenticatedUser, permission: string) {
    return (
      this.has(actor, permission) &&
      this.access.hasCompanyScope(narrowActorToPermissions(actor, [permission]))
    );
  }

  private async members(actor: AuthenticatedUser) {
    return (await this.companies.listUserCompanies(actor.id))
      .map((company) => actorForCompany(actor, company))
      .filter((member) =>
        developmentPermissions.some((permission) =>
          this.has(member, permission),
        ),
      );
  }

  async scope(actor: AuthenticatedUser) {
    return (await this.members(actor)).map((member) => ({
      companyId: member.companyId,
      companyName: member.companyName,
    }));
  }

  async overview(
    actor: AuthenticatedUser,
    filters: DevelopmentOverviewDto,
    exportOnly = false,
  ) {
    const from = normalizeDateInput(filters.from, 'from');
    const to = normalizeDateInput(filters.to, 'to');
    const area = filters.area ?? 'all';
    if (to < from || Date.parse(to) - Date.parse(from) > 370 * 86_400_000)
      throw new BadRequestException(
        'Choose a reporting range of up to one year.',
      );
    if (
      filters.status &&
      (area === 'all' || !statuses[area].includes(filters.status))
    )
      throw new BadRequestException(
        'Choose a status for the selected reporting area.',
      );
    if (
      !filters.companyId &&
      (filters.employeeId || filters.branchId || filters.departmentId)
    )
      throw new BadRequestException(
        'Select a company before filtering by employee, branch or department.',
      );
    const companies = (await this.members(actor)).filter(
      (member) => !filters.companyId || filters.companyId === member.companyId,
    );
    if (!companies.length)
      throw new ForbiddenException(
        'No authorized company matches this report.',
      );
    const output: Array<{
      companyId: number;
      companyName: string;
      sections: KpiReportSection[];
    }> = [];
    for (const member of companies) {
      const sections = await this.sections(
        member,
        { ...filters, from, to },
        area,
        exportOnly,
      );
      if (sections.length)
        output.push({
          companyId: member.companyId!,
          companyName: member.companyName!,
          sections,
        });
    }
    if (exportOnly && !output.length)
      throw new ForbiddenException(
        'An export grant is required for the selected reporting area.',
      );
    return { from, to, area, companies: output };
  }

  private async sections(
    actor: AuthenticatedUser,
    filters: DevelopmentOverviewDto,
    area: DevelopmentArea,
    exportOnly: boolean,
  ) {
    const companyId = actor.companyId!;
    const view = (name: DevelopmentArea, grant: string) =>
      (area === 'all' || area === name) &&
      (!exportOnly || this.companyPermission(actor, grant));
    const sections: Array<Promise<KpiReportSection[]>> = [];
    const hr = this.companyPermission(actor, 'kpi:administer');
    const manager = this.has(actor, 'kpi:manage');
    const executive =
      !hr && !manager && this.companyPermission(actor, 'kpi:read');
    if (
      view('kpi', 'kpi_reports:export') &&
      (hr || manager || executive) &&
      !(executive && filters.employeeId)
    ) {
      const employeeIds =
        hr || executive
          ? null
          : await this.access.getAccessibleEmployeeIds(
              narrowActorToPermissions(actor, ['kpi:manage']),
            );
      const reporting =
        !hr && !executive
          ? (await this.access.getReportingEmployeeIds(actor)).filter(
              (id) => employeeIds === null || employeeIds.includes(id),
            )
          : null;
      sections.push(
        kpiOverview(
          this.db,
          { companyId, employeeIds: reporting, departmentOnly: executive },
          filters,
        ),
      );
    }
    if (view('performance', 'kpi_reports:export') && hr)
      sections.push(
        appraisalOverview(this.db, { companyId, employeeIds: null }, filters),
      );
    if (
      view('recognition', 'engagement:export') &&
      this.has(actor, 'engagement:read')
    )
      sections.push(
        recognitionOverview(this.db, this.engagement, actor, filters),
      );
    if (
      view('rewards', 'engagement:reward-export') &&
      this.has(actor, 'engagement:finance')
    )
      sections.push(
        rewardsOverview(
          this.db,
          this.engagement,
          actor,
          filters,
          this.companyPermission(actor, 'engagement:finance'),
        ),
      );
    if (view('training', 'training:export')) {
      const available = trainingRead.filter((permission) =>
        this.has(actor, permission),
      );
      const budget = this.companyPermission(actor, 'training:budget');
      if (available.length || budget) {
        const scopes = await Promise.all(
          available.map((permission) =>
            this.access.getAccessibleEmployeeIds(
              narrowActorToPermissions(actor, [permission]),
            ),
          ),
        );
        const roster = scopes.some((value) => value === null)
          ? null
          : [...new Set(scopes.flatMap((value) => value ?? []))];
        sections.push(
          trainingOverview(
            this.db,
            this.training,
            actor,
            filters,
            roster,
            Boolean(available.length),
            budget,
            Boolean(filters.companyId),
          ),
        );
      }
    }
    return (await Promise.all(sections)).flat();
  }

  async report(
    actor: AuthenticatedUser,
    filters: DevelopmentOverviewDto,
  ): Promise<KpiReportDocument> {
    const overview = await this.overview(actor, filters, true);
    return {
      title: 'People and development dashboard',
      kind: 'hr',
      generatedAt: new Date().toISOString(),
      company:
        overview.companies.length === 1
          ? overview.companies[0].companyName
          : 'Authorized companies',
      period: `${overview.from} to ${overview.to}`,
      filters: { ...filters },
      page: 1,
      pageSize: overview.companies.reduce(
        (sum, company) =>
          sum +
          company.sections.reduce(
            (count, section) => count + section.rows.length,
            0,
          ),
        0,
      ),
      summary: [
        overview.companies.length + ' authorized companies in this export',
      ],
      limitations: [
        'Values are separated by company and currency. The export includes only the reporting areas for which you have company-wide export permission.',
      ],
      sections: overview.companies.flatMap((company) =>
        company.sections.map((section) => ({
          ...section,
          title: `${company.companyName} · ${section.title}`,
        })),
      ),
    };
  }
}
