import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import {
  csvCell,
  exportOrganizationWorkforceReport,
} from '../companies/organization-workforce-exports';
import {
  OrganizationWorkforceReport,
  OrganizationWorkforceReportService,
} from '../companies/organization-workforce-report.service';
import { OrganizationWorkforceExportFormat } from '../companies/dtos/organization-workforce-report.dto';
import { exportOrganizationTable } from '../companies/organization-tabular-export';
import type { OrganizationWorkforceReportDto } from '../companies/dtos/organization-workforce-report.dto';
import { OrganizationsService } from '../companies/organizations.service';
import { PayrollMoney } from '../hr/payroll/services/payroll-money.util';
import { SecurityEventsService } from '../security/security-events.service';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import {
  financeReportGrants,
  OrganizationPortfolioAccess,
} from './organization-portfolio-access.service';
import type {
  FinanceReportApprovalDto,
  PortfolioKind,
} from './organization-portfolio.dto';

const payrollColumns = [
  'gross_pay',
  'deductions',
  'net_pay',
  'employer_cost',
  'cash_due',
  'confirmed_cash',
] as const;
type Amounts = Record<(typeof payrollColumns)[number], string>;
type PayrollRow = Amounts & {
  company_id: number;
  company_name: string;
  period_start: string;
  period_end: string;
  currency: string;
};
export type GroupPayrollReport = {
  organization: { id: number; name: string };
  period: { from: string; to: string };
  date_basis: 'PAYROLL_PERIOD_START_DATE';
  generatedAt: string;
  rows: PayrollRow[];
  totals: (Amounts & { currency: string })[];
};
export type PortfolioSnapshot =
  | { kind: 'PAYROLL'; data: GroupPayrollReport }
  | { kind: 'WORKFORCE'; data: OrganizationWorkforceReport };

type FinanceApproval = {
  active: boolean;
  approval_reference: string;
  approved_at: Date;
};

@Injectable()
export class OrganizationPortfolioReports {
  constructor(
    private readonly db: DataSource,
    private readonly access: OrganizationPortfolioAccess,
    private readonly workforce: OrganizationWorkforceReportService,
    private readonly config: ConfigService,
    private readonly events: SecurityEventsService,
    private readonly organizations: OrganizationsService,
  ) {}

  workspace(organizationId: number, actor: AuthenticatedUser) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const permits = async (check: () => void | Promise<void>) => {
        try {
          await check();
          return true;
        } catch (error) {
          if (!(error instanceof ForbiddenException)) throw error;
          return false;
        }
      };
      const roster = await this.organizations.listCompanies(
        actor,
        organizationId,
        manager,
        'central-hr',
      );
      const local = await this.access.memberships(
        manager,
        actor,
        roster.map(({ id }) => id),
      );
      const workforceEnabled = await permits(() =>
        this.organizations.authorize(
          actor,
          organizationId,
          'workforce-reporting',
          manager,
        ),
      );
      const workforce = workforceEnabled
        ? await this.organizations.listCompanies(
            actor,
            organizationId,
            manager,
            'workforce-reporting',
          )
        : [];
      const approved = await manager.query<{ company_id: number }[]>(
        `SELECT company_id FROM organization_payroll_report_approvals WHERE organization_id=$1 AND active`,
        [organizationId],
      );
      return Promise.all(
        roster.map(async ({ id, name, slug }) => {
          const member = local.get(id);
          const payroll =
            approved.some(({ company_id }) => company_id === id) &&
            (await permits(() =>
              this.access.requireLocal(member, 'PAYROLL', 'preview'),
            ));
          return {
            id,
            name,
            slug,
            payroll,
            schedule_payroll:
              payroll &&
              (await permits(() =>
                this.access.requireLocal(member, 'PAYROLL', 'schedule'),
              )),
            schedule_workforce:
              workforce.some((company) => company.id === id) &&
              (await permits(() =>
                this.access.requireLocal(member, 'WORKFORCE', 'schedule'),
              )),
            intake: await permits(() =>
              this.access.requireLocal(member, 'IMPORT', 'preview'),
            ),
          };
        }),
      );
    });
  }

  payroll(
    organizationId: number,
    actor: AuthenticatedUser,
    query: OrganizationWorkforceReportDto,
  ) {
    const ids = query.company_ids?.split(',').map(Number) ?? [];
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const report = await this.build(
        manager,
        organizationId,
        actor,
        'PAYROLL',
        ids,
        query.date_from,
        query.date_to,
      );
      if (report.kind !== 'PAYROLL')
        throw new Error('Expected a payroll report.');
      return report.data;
    });
  }

  exportPayroll(
    organizationId: number,
    actor: AuthenticatedUser,
    query: OrganizationWorkforceReportDto,
    context: AuditRequestContext,
    format = OrganizationWorkforceExportFormat.CSV,
  ) {
    const ids = query.company_ids?.split(',').map(Number) ?? [];
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const snapshot = await this.build(
        manager,
        organizationId,
        actor,
        'PAYROLL',
        ids,
        query.date_from,
        query.date_to,
      );
      const file = await this.exportSnapshot(snapshot, format);
      await this.events.log(
        {
          eventType: SecurityEventType.ORGANIZATION_REPORT_DOWNLOADED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          context,
          resourceType: 'organization_payroll_report',
          resourceId: organizationId,
          metadata: {
            company_ids: ids,
            period_from: query.date_from,
            period_to: query.date_to,
          },
        },
        manager,
      );
      return file;
    });
  }

  private approver(actor: AuthenticatedUser) {
    return companyPermissionDecision(
      actor,
      [...financeReportGrants, ['payroll:workflow-manage']],
      'company',
    );
  }

  async financeApproval(actor: AuthenticatedUser) {
    const { companyId } = this.approver(actor);
    const [row] = await this.db.query<
      (FinanceApproval & { organization_id: number; name: string })[]
    >(
      `SELECT o.id AS organization_id, o.name, COALESCE(a.active,false) AS active, a.approval_reference, a.approved_at
       FROM companies c JOIN organizations o ON o.id=c.organization_id AND o.status='active'
       LEFT JOIN organization_payroll_report_approvals a ON (a.company_id,a.organization_id)=(c.id,o.id)
       WHERE c.id=$1 AND c.status='active'`,
      [companyId],
    );
    if (!row)
      throw new NotFoundException(
        'This company has no active organization for group reporting.',
      );
    return row;
  }

  updateFinanceApproval(
    actor: AuthenticatedUser,
    dto: FinanceReportApprovalDto,
    context: AuditRequestContext,
  ) {
    const { companyId } = this.approver(actor);
    return this.db.transaction(async (manager) => {
      const [parent] = await manager.query<{ id: number; name: string }[]>(
        `SELECT o.id, o.name FROM companies c JOIN organizations o ON o.id=c.organization_id AND o.status='active'
         WHERE c.id=$1 AND c.status='active' FOR UPDATE OF c`,
        [companyId],
      );
      if (!parent)
        throw new NotFoundException(
          'This company has no active organization for group reporting.',
        );
      const [current] = await manager.query<FinanceApproval[]>(
        `SELECT active, approval_reference, approved_at FROM organization_payroll_report_approvals
         WHERE (organization_id,company_id)=($1,$2)`,
        [parent.id, companyId],
      );
      if (
        current?.active === dto.active &&
        current.approval_reference === dto.approval_reference
      ) {
        return { ...current, organization_id: parent.id, name: parent.name };
      }
      const [saved] = await manager.query<FinanceApproval[]>(
        `INSERT INTO organization_payroll_report_approvals(organization_id, company_id, approved_by, approval_reference, active)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT(organization_id, company_id) DO UPDATE SET active=EXCLUDED.active,
         approval_reference=EXCLUDED.approval_reference, approved_by=EXCLUDED.approved_by, approved_at=now()
         RETURNING active, approval_reference, approved_at`,
        [parent.id, companyId, actor.id, dto.approval_reference, dto.active],
      );
      await this.events.log(
        {
          eventType:
            SecurityEventType.ORGANIZATION_PAYROLL_REPORT_APPROVAL_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          resourceType: 'organization_payroll_report',
          resourceId: parent.id,
          context,
          reason: dto.approval_reference,
          oldValues: current ?? null,
          newValues: { active: dto.active, organization_id: parent.id },
        },
        manager,
      );
      return { ...saved, organization_id: parent.id, name: parent.name };
    });
  }

  async build(
    manager: EntityManager,
    organizationId: number,
    actor: AuthenticatedUser,
    kind: PortfolioKind,
    ids: number[],
    from: string,
    to: string,
    scheduled = false,
  ): Promise<PortfolioSnapshot> {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    const max = this.config.get<number>('DASHBOARD_MAX_DATE_RANGE_DAYS') ?? 366;
    if (!Number.isFinite(days) || days < 0 || days > max)
      throw new BadRequestException(
        `Choose a reporting period within ${max} days.`,
      );
    await this.access.require(
      manager,
      organizationId,
      actor,
      ids,
      kind,
      scheduled ? 'schedule' : 'preview',
    );
    if (kind === 'WORKFORCE') {
      const report = await this.workforce.report(
        actor,
        organizationId,
        {
          date_from: from,
          date_to: to,
          company_ids: ids.join(','),
        },
        manager,
      );
      return {
        kind,
        data: {
          ...report,
          availableCompanies: report.rows.map(({ id, name }) => ({ id, name })),
          rows: report.rows.map((row) => ({ ...row, canEnter: false })),
        },
      };
    }
    const [organization] = await manager.query<
      GroupPayrollReport['organization'][]
    >('SELECT id, name FROM organizations WHERE id=$1', [organizationId]);
    // This is the same recorded payroll register source and date basis as the company report.
    const rows = await manager.query<PayrollRow[]>(
      `
      SELECT p.company_id, c.name AS company_name, p.period_start::text, p.period_end::text, p.currency,
        ${payrollColumns.map((column) => `COALESCE(SUM(p.${column}),0)::text AS ${column}`).join(',')}
      FROM analytics.payroll_register p JOIN companies c ON c.id = p.company_id AND c.organization_id = $1
      WHERE p.company_id = ANY($2::int[]) AND p.period_start BETWEEN $3::date AND $4::date
      GROUP BY p.company_id,c.name,p.period_start,p.period_end,p.currency
      ORDER BY p.period_start,p.period_end,c.name,p.company_id,p.currency LIMIT 5001
    `,
      [organizationId, ids, from, to],
    );
    if (rows.length > 5000)
      throw new BadRequestException(
        'Narrow the reporting period or the company selection.',
      );
    const currencies = new Map<string, bigint[]>();
    for (const row of rows) {
      const totals =
        currencies.get(row.currency) ?? payrollColumns.map(() => 0n);
      payrollColumns.forEach((column, index) => {
        totals[index] += PayrollMoney.toCents(row[column]);
      });
      currencies.set(row.currency, totals);
    }
    return {
      kind,
      data: {
        organization,
        period: { from, to },
        date_basis: 'PAYROLL_PERIOD_START_DATE',
        generatedAt: new Date().toISOString(),
        rows,
        totals: Array.from(currencies, ([currency, values]) => ({
          currency,
          ...(Object.fromEntries(
            payrollColumns.map((column, index) => [
              column,
              PayrollMoney.fromCents(values[index]),
            ]),
          ) as Amounts),
        })).sort((a, b) => a.currency.localeCompare(b.currency)),
      },
    };
  }

  async exportSnapshot(
    snapshot: PortfolioSnapshot,
    format: OrganizationWorkforceExportFormat,
  ) {
    if (snapshot.kind === 'WORKFORCE')
      return exportOrganizationWorkforceReport(snapshot.data, format);
    const report = snapshot.data;
    const heading = [
      'Company',
      'Period start',
      'Period end',
      'Currency',
      'Gross pay',
      'Deductions',
      'Net pay',
      'Employer cost',
      'Cash due',
      'Confirmed cash',
    ];
    if (format !== OrganizationWorkforceExportFormat.CSV) {
      return exportOrganizationTable(
        {
          title: 'Group payroll register',
          filename: `group-payroll-${report.organization.id}-${report.period.from}-${report.period.to}`,
          metadata: [
            ['Organization', report.organization.name],
            ['From', report.period.from],
            ['Through', report.period.to],
            ['Generated (UTC)', report.generatedAt],
          ],
          heading,
          widths: [18, 9, 9, 7, 12, 12, 12, 12, 12, 12],
          rows: [
            ...report.rows.map((row) => [
              row.company_name,
              row.period_start,
              row.period_end,
              row.currency,
              ...payrollColumns.map((column) => row[column]),
            ]),
            ...report.totals.map((row) => [
              'Selected companies total',
              '',
              '',
              row.currency,
              ...payrollColumns.map((column) => row[column]),
            ]),
          ],
        },
        format,
      );
    }
    const metadata = [
      report.organization.name,
      report.period.from,
      report.period.to,
      report.generatedAt,
    ].map(csvCell);
    const lines = [
      [
        'Organization',
        'Report from',
        'Report through',
        'Generated (UTC)',
        ...heading,
      ]
        .map(csvCell)
        .join(','),
      ...report.rows.map((row) =>
        [
          ...metadata,
          csvCell(row.company_name),
          csvCell(row.period_start),
          csvCell(row.period_end),
          csvCell(row.currency),
          ...payrollColumns.map((column) => row[column]),
        ].join(','),
      ),
      ...report.totals.map((row) =>
        [
          ...metadata,
          'Selected companies total',
          '',
          '',
          csvCell(row.currency),
          ...payrollColumns.map((column) => row[column]),
        ].join(','),
      ),
    ];
    return {
      buffer: Buffer.from(lines.join('\r\n') + '\r\n'),
      contentType: 'text/csv; charset=utf-8',
      filename: `group-payroll-${report.organization.id}-${report.period.from}-${report.period.to}.csv`,
    };
  }
}
