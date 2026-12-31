import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import type { OrganizationWorkforceReportDto } from './dtos/organization-workforce-report.dto';
import { OrganizationsService } from './organizations.service';

export const workforceMetrics = {
  closingHeadcount: 'Period-end headcount',
  joiners: 'Joiners',
  completedExits: 'Completed exits',
  attendanceDays: 'Attendance records',
  presentDays: 'Days marked present',
  approvedLeaveRequests: 'Approved leave requests',
} as const;

type WorkforceMetric = keyof typeof workforceMetrics;
type WorkforceTotals = Record<WorkforceMetric, number>;
export const workforceMetricKeys = Object.keys(
  workforceMetrics,
) as WorkforceMetric[];

export type OrganizationWorkforceReport = {
  organization: { id: number; name: string };
  period: { from: string; to: string };
  generatedAt: string;
  availableCompanies: { id: number; name: string }[];
  rows: ({
    id: number;
    name: string;
    legalName: string;
    canEnter: boolean;
  } & WorkforceTotals)[];
  totals: WorkforceTotals;
};

@Injectable()
export class OrganizationWorkforceReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly organizations: OrganizationsService,
    private readonly config: ConfigService,
  ) {}

  async report(
    actor: AuthenticatedUser,
    organizationId: number,
    query: OrganizationWorkforceReportDto,
    snapshot?: EntityManager,
  ): Promise<OrganizationWorkforceReport> {
    const from = query.date_from;
    const to = query.date_to;
    const elapsedDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    const maxDays =
      this.config.get<number>('DASHBOARD_MAX_DATE_RANGE_DAYS') ?? 366;
    if (elapsedDays < 0 || elapsedDays > maxDays)
      throw new BadRequestException(
        `Select a reporting period in date order within ${maxDays} days.`,
      );
    const requestedIds = query.company_ids?.split(',').map(Number);
    if (
      requestedIds &&
      (new Set(requestedIds).size !== requestedIds.length ||
        requestedIds.some((id) => id > 2_147_483_647))
    )
      throw new BadRequestException('Select distinct valid company IDs.');

    const read = async (manager: EntityManager) => {
      await this.organizations.authorize(
        actor,
        organizationId,
        'workforce-reporting',
        manager,
      );
      const [organization] = await manager.query<
        { id: number; name: string }[]
      >('SELECT id, name FROM organizations WHERE id = $1', [organizationId]);
      const allowed = await this.organizations.listCompanies(
        actor,
        organizationId,
        manager,
        'workforce-reporting',
      );
      const allowedById = new Map(
        allowed.map((company) => [company.id, company]),
      );
      if (requestedIds?.some((id) => !allowedById.has(id)))
        throw new ForbiddenException(
          'The report includes a company outside your access.',
        );

      const results = await manager.query<
        Omit<OrganizationWorkforceReport['rows'][number], 'canEnter'>[]
      >(
        `
        WITH selected AS (
          SELECT id, name, COALESCE(NULLIF(BTRIM(metadata #>> '{legal,legal_name}'), ''), name) AS "legalName"
          FROM companies WHERE organization_id = $1 AND status = 'active' AND id = ANY($2::int[])
        ),
        workforce AS (
          SELECT e.company_id,
            COUNT(*) FILTER (WHERE e.hire_date <= $4::date AND
              (e.exit_date IS NULL OR e.exit_date >= $4::date))::int AS balance,
            COUNT(*) FILTER (WHERE e.hire_date BETWEEN $3::date AND $4::date)::int AS joiners
          FROM employees e JOIN selected c ON c.id = e.company_id
          WHERE e.hire_date <= $4::date
          GROUP BY e.company_id
        ),
        exits AS (
          SELECT r.company_id, COUNT(*)::int AS completed
          FROM offboarding_requests r
          JOIN selected c ON c.id = r.company_id
          JOIN employees e ON (e.company_id, e.id) = (r.company_id, r.employee_id)
          WHERE r.status = 'completed' AND r.last_working_date BETWEEN $3::date AND $4::date
          GROUP BY r.company_id
        ),
        attendance_by_employee AS (
          SELECT s.company_id, s.employee_id, COUNT(*)::int AS recorded,
            COUNT(*) FILTER (WHERE s.primary_status = 'PRESENT')::int AS present
          FROM attendance_daily_summaries s
          JOIN selected c ON c.id = s.company_id
          WHERE s.attendance_date BETWEEN $3::date AND $4::date
          GROUP BY s.company_id, s.employee_id
        ),
        attendance AS (
          SELECT s.company_id, SUM(s.recorded)::int AS recorded, SUM(s.present)::int AS present
          FROM attendance_by_employee s
          JOIN employees e ON (e.company_id, e.id) = (s.company_id, s.employee_id)
          GROUP BY s.company_id
        ),
        leave AS (
          SELECT r.company_id, COUNT(*)::int AS approved
          FROM leave_requests r
          JOIN selected c ON c.id = r.company_id
          JOIN employees e ON (e.company_id, e.id) = (r.company_id, r.employee_id)
          WHERE r.status = 'approved' AND r.start_date <= $4::date AND r.end_date >= $3::date
          GROUP BY r.company_id
        )
        SELECT c.id, c.name, c."legalName",
          COALESCE(w.balance, 0) AS "closingHeadcount",
          COALESCE(w.joiners, 0) AS joiners,
          COALESCE(x.completed, 0) AS "completedExits",
          COALESCE(a.recorded, 0) AS "attendanceDays",
          COALESCE(a.present, 0) AS "presentDays",
          COALESCE(l.approved, 0) AS "approvedLeaveRequests"
        FROM selected c
        LEFT JOIN workforce w ON w.company_id = c.id
        LEFT JOIN exits x ON x.company_id = c.id
        LEFT JOIN attendance a ON a.company_id = c.id
        LEFT JOIN leave l ON l.company_id = c.id
        ORDER BY c.name, c.id
        `,
        [organizationId, requestedIds ?? allowed.map(({ id }) => id), from, to],
      );
      const rows = results.map((row) => ({
        ...row,
        canEnter: allowedById.get(row.id)?.canEnter ?? false,
      }));
      const totals = {
        closingHeadcount: 0,
        joiners: 0,
        completedExits: 0,
        attendanceDays: 0,
        presentDays: 0,
        approvedLeaveRequests: 0,
      };
      for (const row of rows)
        for (const metric of workforceMetricKeys) totals[metric] += row[metric];

      return {
        organization,
        period: { from, to },
        generatedAt: new Date().toISOString(),
        availableCompanies: allowed.map(({ id, name }) => ({ id, name })),
        rows,
        totals,
      };
    };
    return snapshot
      ? read(snapshot)
      : this.dataSource.transaction('REPEATABLE READ', read);
  }
}
