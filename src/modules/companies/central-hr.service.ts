import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  companyPermissionDecision,
  resolveActionEmployeeIds,
} from '../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import { HrAccessService } from '../hr/shared/hr-access.service';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { SecurityEventsService } from '../security/security-events.service';
import { CompaniesService } from './companies.service';
import { OrganizationsService } from './organizations.service';
import {
  centralHrAreas,
  type CentralHrArea,
  type CentralHrCompanyQuery,
  type CentralHrEmployeeQuery,
  type CentralHrPageQuery,
  type CentralHrReportQuery,
} from './dtos/central-hr.dto';
import { OrganizationWorkforceExportFormat } from './dtos/organization-workforce-report.dto';
import { exportOrganizationTable } from './organization-tabular-export';
import {
  centralHrApprovalsSql,
  centralHrEmployeesSql,
  centralHrMetricsSql,
  centralHrReportSources,
} from './central-hr-queries';

const metricsPermissions: Record<CentralHrArea, string[]> = {
  kpi: ['kpi_analytics:company-read'],
  recruitment: ['recruitment:manage'],
  training: [
    'training:configure',
    'training:manage',
    'training:approve',
    'training:export',
  ],
  recognition: ['engagement:read'],
};

export const centralHrTemplatePermission: Record<CentralHrArea, string> = {
  kpi: 'kpi_templates:create',
  recruitment: 'recruitment:manage',
  training: 'training:configure',
  recognition: 'engagement:configure',
};

const pageSize = 30;
const reportExportLimit = 5_000;
const reportExportGrants: Record<CentralHrArea, string[]> = {
  kpi: ['analytics:exports'],
  recruitment: ['analytics:exports'],
  training: ['training:export'],
  recognition: ['engagement:export'],
};
const reportTitles: Record<CentralHrArea, string> = {
  kpi: 'KPI assignments',
  recruitment: 'Recruitment requests',
  training: 'Training sessions',
  recognition: 'Recognition and awards',
};

type ReportRow = {
  id: number;
  companyId: number;
  company: string;
  title: string;
  status: string;
  createdOn: string;
};

export function hasCompanyWidePermission(
  actor: AuthenticatedUser,
  alternatives: string[],
) {
  try {
    companyPermissionDecision(actor, [alternatives], 'company');
    return true;
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
}

@Injectable()
export class CentralHrService {
  constructor(
    private readonly database: DataSource,
    private readonly organizations: OrganizationsService,
    private readonly companies: CompaniesService,
    private readonly hrAccess: HrAccessService,
    private readonly events: SecurityEventsService,
  ) {}

  async scope(
    manager: EntityManager,
    actor: AuthenticatedUser,
    organizationId: number,
    companyId?: number,
  ) {
    await this.organizations.authorize(
      actor,
      organizationId,
      'central-hr',
      manager,
    );
    const companies = await this.organizations.listCompanies(
      actor,
      organizationId,
      manager,
      'central-hr',
    );
    if (
      companyId !== undefined &&
      !companies.some((company) => company.id === companyId)
    ) {
      throw new ForbiddenException(
        'This company is outside your Central HR appointment.',
      );
    }
    const selected =
      companyId === undefined
        ? companies
        : companies.filter((company) => company.id === companyId);
    const memberships = await this.companies.listUserCompanies(
      actor.id,
      manager,
      selected.map(({ id }) => id),
    );
    const localActors = memberships.map(
      (membership): AuthenticatedUser => ({
        id: actor.id,
        email: actor.email,
        scope: 'company',
        userType: actor.userType,
        companyId: membership.companyId,
        companyMembershipId: membership.membershipId,
        employeeId: membership.employeeId ?? undefined,
        roles: membership.roles,
        permissions: membership.permissions,
        grants: membership.grants,
        companyModules: membership.modules,
      }),
    );
    return { companies, localActors };
  }

  overview(
    organizationId: number,
    actor: AuthenticatedUser,
    query: CentralHrCompanyQuery,
  ) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const { companies, localActors } = await this.scope(
        manager,
        actor,
        organizationId,
        query.company_id,
      );
      const [{ name }] = await manager.query<{ name: string }[]>(
        'SELECT name FROM organizations WHERE id = $1',
        [organizationId],
      );
      const visibility = centralHrAreas.map((area) => ({
        area,
        companyIds: localActors
          .filter((local) =>
            hasCompanyWidePermission(local, metricsPermissions[area]),
          )
          .map((local) => local.companyId!),
      }));
      const counts = await manager.query<
        {
          companyId: number;
          area: CentralHrArea;
          status: string;
          count: number;
        }[]
      >(
        centralHrMetricsSql,
        visibility.map(({ companyIds }) => companyIds),
      );
      return { name, companies, visibility, counts };
    });
  }

  report(
    organizationId: number,
    actor: AuthenticatedUser,
    query: CentralHrReportQuery,
  ) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const page = query.page ?? 1;
      const rows = await this.reportRows(
        manager,
        organizationId,
        actor,
        query,
        pageSize + 1,
        (page - 1) * pageSize,
      );
      return {
        rows: rows.slice(0, pageSize),
        page,
        hasMore: rows.length > pageSize,
      };
    });
  }

  exportReport(
    organizationId: number,
    actor: AuthenticatedUser,
    query: CentralHrReportQuery,
    context: AuditRequestContext,
  ) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const format = query.format ?? OrganizationWorkforceExportFormat.CSV;
      const rows = await this.reportRows(
        manager,
        organizationId,
        actor,
        query,
        reportExportLimit + 1,
        0,
        true,
      );
      if (rows.length > reportExportLimit) {
        throw new BadRequestException(
          'Narrow the company or date range to export up to 5,000 records.',
        );
      }
      const [{ name }] = await manager.query<{ name: string }[]>(
        'SELECT name FROM organizations WHERE id = $1',
        [organizationId],
      );
      const file = await exportOrganizationTable(
        {
          title: reportTitles[query.area],
          filename: `central-hr-${query.area}-${query.date_from}-${query.date_to}`,
          metadata: [
            ['Organization', name],
            ['Created from (UTC)', query.date_from],
            ['Created through (UTC)', query.date_to],
            ['Status filter', query.status || 'All'],
          ],
          heading: ['Company', 'Reference', 'Title', 'Status', 'Created (UTC)'],
          widths: [19, 8, 43, 16, 14],
          rows: rows.map((row) => [
            row.company,
            row.id,
            row.title,
            row.status,
            row.createdOn,
          ]),
        },
        format,
      );
      await this.events.log(
        {
          eventType: SecurityEventType.ORGANIZATION_REPORT_DOWNLOADED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          resourceType: 'central_hr_report',
          resourceId: organizationId,
          metadata: {
            area: query.area,
            company_id: query.company_id,
            format,
            rows: rows.length,
          },
          context,
        },
        manager,
      );
      return file;
    });
  }

  private async reportRows(
    manager: EntityManager,
    organizationId: number,
    actor: AuthenticatedUser,
    query: CentralHrReportQuery,
    limit: number,
    offset: number,
    exporting = false,
  ) {
    if (query.date_from > query.date_to) {
      throw new BadRequestException(
        'The end date must be on or after the start date.',
      );
    }
    const { localActors } = await this.scope(
      manager,
      actor,
      organizationId,
      query.company_id,
    );
    const allowed = localActors.filter((local) =>
      hasCompanyWidePermission(local, metricsPermissions[query.area]),
    );
    if (
      (query.company_id !== undefined && !allowed.length) ||
      (exporting &&
        (!allowed.length ||
          allowed.some(
            (local) =>
              !hasCompanyWidePermission(local, reportExportGrants[query.area]),
          )))
    ) {
      throw new ForbiddenException(
        'The requested companies require company-wide report permissions.',
      );
    }
    await manager.query("SET LOCAL TIME ZONE 'UTC'");
    return manager.query<ReportRow[]>(
      `
      SELECT item.id, item.company_id AS "companyId", company.name AS company,
        item.title, item.status, to_char(item.created_at, 'YYYY-MM-DD') AS "createdOn"
      FROM (${centralHrReportSources[query.area]}) item
      JOIN companies company ON company.id = item.company_id
      WHERE item.created_at >= $2::date AND item.created_at < $3::date + 1
        AND ($4 = '' OR upper(item.status) = upper($4))
      ORDER BY item.created_at DESC, item.company_id, item.id DESC LIMIT $5 OFFSET $6
    `,
      [
        allowed.map((local) => local.companyId),
        query.date_from,
        query.date_to,
        query.status ?? '',
        limit,
        offset,
      ],
    );
  }

  employees(
    organizationId: number,
    actor: AuthenticatedUser,
    query: CentralHrEmployeeQuery,
  ) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const { localActors } = await this.scope(
        manager,
        actor,
        organizationId,
        query.company_id,
      );
      const grants = await Promise.all(
        localActors.map(async (local) => {
          try {
            const decision = companyPermissionDecision(
              local,
              [['employees:read']],
              'employee',
            );
            const employeeIds = await resolveActionEmployeeIds(
              local,
              decision,
              (scoped) => this.hrAccess.getAccessibleEmployeeIds(scoped),
            );
            return {
              company_id: decision.companyId,
              employee_ids: employeeIds,
            };
          } catch (error) {
            if (error instanceof ForbiddenException) return null;
            throw error;
          }
        }),
      );
      return this.page(
        manager,
        centralHrEmployeesSql,
        [JSON.stringify(grants.filter(Boolean)), query.search ?? ''],
        query.page,
      );
    });
  }

  approvals(
    organizationId: number,
    actor: AuthenticatedUser,
    query: CentralHrPageQuery,
  ) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const { localActors } = await this.scope(
        manager,
        actor,
        organizationId,
        query.company_id,
      );
      const assignments = localActors.map((local) => ({
        company_id: local.companyId,
        membership_id: local.companyMembershipId,
        employee_id: local.employeeId ?? null,
        recruitment_hr: hasCompanyWidePermission(local, ['recruitment:manage']),
        recognition_approver:
          hasCompanyWidePermission(local, ['engagement:approve']) &&
          hasCompanyWidePermission(local, ['engagement:read']),
      }));
      return this.page(
        manager,
        centralHrApprovalsSql,
        [JSON.stringify(assignments)],
        query.page,
      );
    });
  }

  private async page(
    manager: EntityManager,
    sql: string,
    params: unknown[],
    page = 1,
  ) {
    const rows = await manager.query<Record<string, unknown>[]>(sql, [
      ...params,
      pageSize + 1,
      (page - 1) * pageSize,
    ]);
    return {
      rows: rows.slice(0, pageSize),
      page,
      hasMore: rows.length > pageSize,
    };
  }
}
