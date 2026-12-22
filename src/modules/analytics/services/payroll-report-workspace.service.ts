import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import { DataSource, EntityManager, In } from 'typeorm';
import { companyPermissionDecision } from '../../../common/authorization/company-action-authorization';
import { PAYROLL_RUN_EXPORT } from '../../../common/authorization/company-action-policy';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { replaceAsciiControls } from '../../../common/utils/ascii-control.util';
import { resolveCompanyModules } from '../../../common/utils/company-modules.util';
import { companyMembershipAccess } from '../../companies/company-membership-access';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { AnalyticsSensitivityEnum } from '../analytics.enums';
import type { PayrollReportWorkspaceDto } from '../dto/payroll-report-workspace.dto';
import { AnalyticsAuditService } from './analytics-core.services';
import { payrollMeasures } from './payroll-report-data';
import { payrollReportingPeriod } from './payroll-reporting-period';

type ReportCompany = {
  id: number;
  name: string;
  financial_year_start_month: number;
  can_export: boolean;
};
type ReportValue = string | number | null;
type ReportRow = Record<string, ReportValue>;
const excelAmountColumns = new Set([
  ...payrollMeasures,
  'cash_amount',
  'previous_gross_pay',
  'gross_variance',
  'previous_employer_cost',
  'principal_transferred',
  'principal_received',
]);

function csvValue(value: ReportValue) {
  const text = replaceAsciiControls(String(value ?? ''));
  const needsEscape =
    /^[\s\uFEFF]*[=+\-@]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text);
  return '"' + (needsEscape ? "'" : '') + text.replace(/"/g, '""') + '"';
}

@Injectable()
export class PayrollReportWorkspaceService {
  constructor(
    private readonly db: DataSource,
    private readonly audit: AnalyticsAuditService,
  ) {}

  private authorize(actor: AuthenticatedUser, exportFile: boolean) {
    return companyPermissionDecision(
      actor,
      [
        ['analytics:reports'],
        ['payroll:runs-read'],
        ...(exportFile ? [['analytics:exports'], [PAYROLL_RUN_EXPORT]] : []),
      ],
      'company',
    );
  }

  private async memberships(
    manager: EntityManager,
    actor: AuthenticatedUser,
    requested?: number[],
  ) {
    this.authorize(actor, false);
    const members = await manager.getRepository(CompanyUser).find({
      where: {
        user_id: actor.id,
        status: 'active',
        company: { status: 'active' },
        ...(requested && { company_id: In(requested) }),
      },
      relations: {
        company: true,
        role_assignments: { role: { permissions: true } },
        permission_assignments: { permission: true },
        permission_denies: { permission: true },
      },
      relationLoadStrategy: 'query',
    });
    const companies = members.flatMap((member) => {
      const modules = resolveCompanyModules(member.company.metadata);
      if (
        modules.features?.insights === false ||
        modules.features?.['insights.analytics'] === false ||
        modules.features?.payroll === false
      )
        return [];
      const localActor = {
        ...actor,
        companyId: member.company_id,
        companyMembershipId: member.id,
        ...companyMembershipAccess(member),
      };
      try {
        this.authorize(localActor, false);
      } catch (error) {
        if (error instanceof ForbiddenException) return [];
        throw error;
      }
      let canExport = true;
      try {
        this.authorize(localActor, true);
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        canExport = false;
      }
      return [
        {
          id: member.company_id,
          name: member.company.name,
          can_export: canExport,
        },
      ];
    });
    const settings = await manager.query<
      { company_id: number; financial_year_start_month: number }[]
    >(
      'SELECT company_id,financial_year_start_month FROM payroll_settings WHERE company_id=ANY($1::int[])',
      [companies.map(({ id }) => id)],
    );
    const monthByCompany = new Map(
      settings.map((item) => [
        item.company_id,
        item.financial_year_start_month,
      ]),
    );
    return companies
      .map(
        (item): ReportCompany => ({
          ...item,
          financial_year_start_month: monthByCompany.get(item.id) ?? 1,
        }),
      )
      .sort(
        (left, right) =>
          Number(right.id === actor.companyId) -
            Number(left.id === actor.companyId) ||
          left.name.localeCompare(right.name),
      );
  }

  async companies(actor: AuthenticatedUser) {
    return this.db.transaction('REPEATABLE READ', (manager) =>
      this.memberships(manager, actor),
    );
  }

  private async load(
    actor: AuthenticatedUser,
    dto: PayrollReportWorkspaceDto,
    exportFile: boolean,
  ) {
    this.authorize(actor, exportFile);
    const period = payrollReportingPeriod(1, dto);
    if (
      Date.parse(period.dateTo) - Date.parse(period.dateFrom) >
      1095 * 86_400_000
    )
      throw new BadRequestException(
        'Choose a reporting range of up to 1095 days.',
      );
    const limit = exportFile ? 50000 : 100;
    const offset = exportFile ? 0 : ((dto.page ?? 1) - 1) * limit;
    const result = await this.db.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const companies = await this.memberships(
          manager,
          actor,
          dto.company_ids,
        );
        if (
          companies.length !== dto.company_ids.length ||
          (exportFile && companies.some(({ can_export }) => !can_export))
        )
          throw new ForbiddenException(
            'Company-wide payroll reporting access is required in every selected company.',
          );
        const params = [
          dto.company_ids,
          period.dateFrom,
          period.dateTo,
          dto.currency ?? null,
        ];
        const totals = await manager.query<ReportRow[]>(
          `
        SELECT p.company_id,c.name AS company,p.currency,COUNT(*)::int AS records,
          SUM(p.gross_pay)::text AS gross_pay,SUM(p.paye)::text AS paye,SUM(p.net_pay)::text AS net_pay,
          SUM(p.employer_cost)::text AS employer_cost,SUM(p.cash_due)::text AS cash_due,
          SUM(p.confirmed_cash)::text AS confirmed_cash,SUM(p.cash_difference)::text AS cash_difference
        FROM analytics.payroll_register p JOIN companies c ON c.id=p.company_id
        WHERE p.company_id=ANY($1::int[]) AND p.period_start BETWEEN $2::date AND $3::date
          AND ($4::text IS NULL OR p.currency=$4)
        GROUP BY GROUPING SETS ((p.company_id,c.name,p.currency),(p.currency))
        ORDER BY p.company_id NULLS LAST,p.currency
      `,
          params,
        );
        const rows = await manager.query<ReportRow[]>(
          this.reportSql(dto.view),
          [...params, limit + 1, offset],
        );
        if (exportFile && rows.length > limit)
          throw new BadRequestException(
            'The report exceeds 50,000 rows. Narrow the company selection or date range.',
          );
        return {
          companies,
          totals,
          rows: rows.slice(0, limit),
          has_more: rows.length > limit,
          page: dto.page ?? 1,
        };
      },
    );
    await this.audit.log({
      actor,
      action: exportFile
        ? 'analytics.payroll_workspace.export'
        : 'analytics.payroll_workspace.view',
      resourceType: 'REPORT',
      resourceCode: dto.view,
      sensitivity: AnalyticsSensitivityEnum.HIGHLY_RESTRICTED,
      metadata: {
        company_ids: dto.company_ids,
        date_from: period.dateFrom,
        date_to: period.dateTo,
        currency: dto.currency,
        page: result.page,
        format: dto.format,
        rows: result.rows.length,
      },
    });
    return result;
  }

  preview(actor: AuthenticatedUser, dto: PayrollReportWorkspaceDto) {
    return this.load(actor, dto, false);
  }

  async export(actor: AuthenticatedUser, dto: PayrollReportWorkspaceDto) {
    const result = await this.load(actor, dto, true);
    const filename = `payroll-${dto.view.toLowerCase()}-${dto.date_from}-${dto.date_to}`;
    const rows = result.rows;
    if (dto.format === 'CSV') {
      const columns = Object.keys(rows[0] ?? { company: null, currency: null });
      const body = [
        columns.map(csvValue).join(','),
        ...rows.map((row) =>
          columns.map((column) => csvValue(row[column])).join(','),
        ),
      ].join('\r\n');
      return {
        filename: filename + '.csv',
        mime: 'text/csv; charset=utf-8',
        buffer: Buffer.from(body, 'utf8'),
      };
    }
    const workbook = new ExcelJS.Workbook();
    for (const [title, records] of [
      ['Payroll totals', result.totals],
      ['Report detail', rows],
    ] as const) {
      const sheet = workbook.addWorksheet(title, {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      sheet.columns = Object.keys(
        records[0] ?? { company: null, currency: null },
      ).map((key) => ({
        key,
        header: key.replaceAll('_', ' '),
        width: Math.max(16, key.length + 4),
      }));
      for (const row of records)
        sheet.addRow(
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              excelAmountColumns.has(key) &&
              typeof value === 'string' &&
              /^-?\d{1,13}(?:\.\d{1,2})?$/.test(value)
                ? Number(value)
                : value,
            ]),
          ),
        );
      for (const column of sheet.columns) {
        if (column.key && excelAmountColumns.has(column.key))
          column.numFmt = '#,##0.00';
      }
      sheet.getRow(1).font = { bold: true };
    }
    return {
      filename: filename + '.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    };
  }

  private reportSql(view: PayrollReportWorkspaceDto['view']) {
    const scope = `p.company_id=ANY($1::int[]) AND p.period_start BETWEEN $2::date AND $3::date
      AND ($4::text IS NULL OR p.currency=$4)`;
    if (view === 'COST')
      return `
      SELECT p.company_id,c.name AS company,p.currency,p.branch,p.department,p.cost_centre,p.organization_evidence,
        SUM(p.gross_pay)::text AS gross_pay,SUM(p.employer_contributions)::text AS employer_contributions,
        SUM(p.gross_pay+p.employer_contributions)::text AS employer_cost
      FROM analytics.payroll_report_allocations p JOIN companies c ON c.id=p.company_id WHERE ${scope}
      GROUP BY p.company_id,c.name,p.currency,p.branch,p.department,p.cost_centre,p.organization_evidence
      ORDER BY p.company_id,p.currency,p.branch,p.department,p.cost_centre,p.organization_evidence LIMIT $5 OFFSET $6`;
    if (view === 'VARIANCE')
      return `
      WITH periods AS (SELECT $2::date AS from_date,$3::date AS to_date,($2::date-($3::date-$2::date+1)) AS prior_start)
      SELECT p.company_id,c.name AS company,p.currency,
        COALESCE(SUM(p.gross_pay) FILTER (WHERE p.period_start>=w.from_date),0)::text AS gross_pay,
        COALESCE(SUM(p.gross_pay) FILTER (WHERE p.period_start<w.from_date),0)::text AS previous_gross_pay,
        (COALESCE(SUM(p.gross_pay) FILTER (WHERE p.period_start>=w.from_date),0)
          -COALESCE(SUM(p.gross_pay) FILTER (WHERE p.period_start<w.from_date),0))::text AS gross_variance,
        COALESCE(SUM(p.employer_cost) FILTER (WHERE p.period_start>=w.from_date),0)::text AS employer_cost,
        COALESCE(SUM(p.employer_cost) FILTER (WHERE p.period_start<w.from_date),0)::text AS previous_employer_cost
      FROM analytics.payroll_register p JOIN companies c ON c.id=p.company_id CROSS JOIN periods w
      WHERE p.company_id=ANY($1::int[]) AND p.period_start BETWEEN w.prior_start AND w.to_date AND ($4::text IS NULL OR p.currency=$4)
      GROUP BY p.company_id,c.name,p.currency ORDER BY p.company_id,p.currency LIMIT $5 OFFSET $6`;
    if (view === 'MOVEMENTS')
      return `
      SELECT s.company_id,c.name AS company,s.currency,s.source_kind,s.source_key,s.reference,s.source_on::text AS evidence_date,
        CASE WHEN s.payload->>'reverse_key' IS NOT NULL THEN -ABS(amount.value) ELSE amount.value END::text AS cash_amount,
        s.payload->>'employee_delta' AS statutory_employee_adjustment,s.payload->>'employer_delta' AS statutory_employer_adjustment,
        j.id AS journal_id,j.posting_on::text AS gl_posting_date,s.payload->>'reverse_key' AS original_source_key
      FROM payroll_ledger_sources s JOIN companies c ON c.id=s.company_id
      LEFT JOIN payroll_ledger_journals j ON (j.company_id,j.source_kind,j.source_key,j.currency)=(s.company_id,s.source_kind,s.source_key,s.currency)
      CROSS JOIN LATERAL (SELECT COALESCE((s.payload->>'amount')::numeric,
        (SELECT SUM((pair->>'amount')::numeric) FROM jsonb_array_elements(s.payload->'pairs') pair)) AS value) amount
      WHERE s.company_id=ANY($1::int[]) AND s.source_on BETWEEN $2::date AND $3::date AND ($4::text IS NULL OR s.currency=$4)
        AND s.source_kind NOT IN ('RUN','EXIT','EXIT_VOID')
      ORDER BY s.company_id,s.source_on,s.source_kind,s.source_key,s.currency LIMIT $5 OFFSET $6`;
    return `
      SELECT p.company_id,c.name AS company,p.currency,p.source_kind,p.reference,p.employee_number,p.employee_name,
        p.period_start::text,p.period_end::text,p.scheduled_payment_date::text,p.last_paid_on::text,
        p.organization->>'branch' AS branch,p.organization->>'department' AS department,p.organization->>'costCentre' AS cost_centre,
        CASE WHEN p.organization IS NOT NULL THEN 'SNAPSHOT' WHEN p.allocations IS NOT NULL THEN 'SPLIT_SNAPSHOT'
          ELSE 'UNAVAILABLE' END AS organization_evidence,
        p.basic_pay::text,p.gross_pay::text,p.taxable_pay::text,p.paye::text,p.employee_contributions::text,
        p.employer_contributions::text,p.deductions::text,p.net_pay::text,p.employer_cost::text,p.arrears::text,p.recoveries::text,
        p.wages_held::text,p.held_wages_paid::text,p.principal_transferred::text,p.principal_received::text,
        p.cash_due::text,p.confirmed_cash::text,p.cash_difference::text,
        p.statutory_employee_adjustment::text,p.statutory_employer_adjustment::text,p.journal_id,p.gl_posting_date::text
      FROM analytics.payroll_register p JOIN companies c ON c.id=p.company_id WHERE ${scope}
        ${view === 'UNPAID' ? 'AND p.cash_difference>0' : ''}
      ORDER BY p.company_id,p.period_start,p.source_kind,p.source_id,p.employee_id LIMIT $5 OFFSET $6`;
  }
}
