import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  IsDateString,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { HrAccessService } from '../../shared/hr-access.service';
import { payrollBusinessDate } from '../../payroll/services/payroll-setup.helpers';
import { lockPayrollLifecycle } from '../../payroll/services/payroll-change-window';
import { PayrollAuditLog } from '../../payroll/entities/payroll-audit-log.entity';
import { NotificationsService } from '../../../notifications/notifications.service';
import { NotificationAutomationSettingsService } from '../../../notifications/automation/notification-automation-settings.service';

export class RetirementPolicyDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to?: string;

  @IsInt()
  @Min(1)
  @Max(120)
  normal_age_years: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(119)
  early_age_years?: number;

  @IsInt()
  @Min(1)
  @Max(730)
  notice_days: number;

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;
}

type RetirementPolicy = RetirementPolicyDto & {
  id: number;
  prepared_by: number;
  approved_by: number | null;
  approved_at: Date | null;
};

const policyPermission = 'offboarding_retirement:policy';
const retirementCandidates = `
  SELECT e.id AS employee_id, e.company_id, e.company_user_id, e.employee_no,
         concat_ws(' ', e.first_name, e.last_name) AS employee_name, p.id AS policy_id, p.notice_days,
         (e.date_of_birth + make_interval(years => p.normal_age_years))::date AS expected_date
    FROM employees e JOIN offboarding_retirement_policies p ON p.company_id = e.company_id
   WHERE p.approved_at IS NOT NULL AND e.employment_status IN ('active', 'suspended') AND e.exit_date IS NULL
     AND e.date_of_birth IS NOT NULL
     AND (e.date_of_birth + make_interval(years => p.normal_age_years))::date >= p.effective_from
     AND (p.effective_to IS NULL OR (e.date_of_birth + make_interval(years => p.normal_age_years))::date <= p.effective_to)
     AND NOT EXISTS (
       SELECT 1 FROM offboarding_requests r WHERE r.company_id = e.company_id AND r.employee_id = e.id
        AND r.offboarding_type = 'retirement' AND r.status NOT IN ('rejected', 'cancelled', 'completed')
     )`;

@Injectable()
export class RetirementPlanningService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly notifications: NotificationsService,
    private readonly advisoryLock: PostgresAdvisoryLockService,
    private readonly automation: NotificationAutomationSettingsService,
  ) {}

  async policies(actor: AuthenticatedUser) {
    const company = await this.policyCompany(actor);
    return this.dataSource.query<RetirementPolicy[]>(
      `SELECT p.*, p.effective_from::text, p.effective_to::text FROM offboarding_retirement_policies p
        WHERE p.company_id = $1 ORDER BY p.effective_from DESC`,
      [company],
    );
  }

  async create(actor: AuthenticatedUser, dto: RetirementPolicyDto) {
    const company = await this.policyCompany(actor);
    const member = this.access.ensureActorMembershipId(actor);
    if (dto.effective_to && dto.effective_to < dto.effective_from) {
      throw new BadRequestException(
        'The retirement policy ends before it starts.',
      );
    }
    if (
      dto.early_age_years != null &&
      dto.early_age_years >= dto.normal_age_years
    )
      throw new BadRequestException(
        'The earliest retirement age must precede the normal retirement age.',
      );
    const [row] = await this.dataSource.query<RetirementPolicy[]>(
      `INSERT INTO offboarding_retirement_policies
         (company_id, effective_from, effective_to, normal_age_years, notice_days, authority_reference, prepared_by, early_age_years)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id, effective_from) DO NOTHING RETURNING *`,
      [
        company,
        dto.effective_from,
        dto.effective_to ?? null,
        dto.normal_age_years,
        dto.notice_days,
        dto.authority_reference.trim(),
        member,
        dto.early_age_years ?? null,
      ],
    );
    if (!row)
      throw new ConflictException('A policy already starts on that date.');
    return row;
  }

  async approve(actor: AuthenticatedUser, id: number) {
    const company = await this.policyCompany(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.policy(manager, company, id);
      if (row.prepared_by === member)
        throw new ForbiddenException(
          'A different member must approve the retirement policy.',
        );
      if (row.approved_by) return row;
      const [overlap] = await manager.query<unknown[]>(
        `SELECT p.id
           FROM offboarding_retirement_policies p
           JOIN offboarding_retirement_policies draft ON draft.company_id = p.company_id
          WHERE p.company_id = $1 AND draft.id = $2 AND p.id <> draft.id AND p.approved_at IS NOT NULL
            AND daterange(p.effective_from, p.effective_to, '[]') && daterange(draft.effective_from, draft.effective_to, '[]')`,
        [company, id],
      );
      if (overlap)
        throw new ConflictException(
          'The effective dates overlap an approved retirement policy.',
        );
      await manager.query(
        `UPDATE offboarding_retirement_policies SET approved_by = $3, approved_at = now()
          WHERE company_id = $1 AND id = $2`,
        [company, id, member],
      );
      return this.policy(manager, company, id);
    });
  }

  async upcoming(
    actor: AuthenticatedUser,
    page: number,
    search?: string,
    limit = 50,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['offboarding_requests:read']),
    );
    return this.dataSource.query<
      {
        employee_id: number;
        employee_no: string;
        employee_name: string;
        policy_id: number;
        expected_date: string;
        overdue: boolean;
      }[]
    >(
      `WITH candidates AS (${retirementCandidates} AND e.company_id = $1 AND ($2::int[] IS NULL OR e.id = ANY($2)))
       SELECT employee_id, employee_no, employee_name, policy_id, expected_date::text,
              expected_date < $3::date AS overdue
         FROM (
           SELECT DISTINCT ON (employee_id) * FROM candidates
            WHERE expected_date <= $3::date + notice_days AND concat_ws(' ', employee_no, employee_name) ILIKE $5
            ORDER BY employee_id, expected_date, policy_id
         ) earliest
        ORDER BY earliest.expected_date, employee_id LIMIT $6 OFFSET $4`,
      [
        company,
        ids,
        payrollBusinessDate(),
        (page - 1) * limit,
        `%${typeof search === 'string' ? search.trim().slice(0, 100) : ''}%`,
        limit,
      ],
    );
  }

  async exportUpcoming(actor: AuthenticatedUser, search?: string) {
    const reportingActor = narrowActorToPermissions(
      actor,
      ['offboarding_requests:read', 'reports:export'],
      true,
    );
    const rows = await this.upcoming(reportingActor, 1, search, 10_001);
    if (rows.length > 10_000)
      throw new BadRequestException(
        'Narrow the upcoming retirement report to 10,000 records or fewer.',
      );
    await this.dataSource.getRepository(PayrollAuditLog).save({
      companyId: this.access.ensureActorCompanyId(actor),
      actorCompanyUserId: actor.companyMembershipId ?? null,
      entityType: 'RETIREMENT_PLANNING_EXPORT',
      entityId: 'upcoming',
      action: 'retirement.upcoming_exported',
      summary: { count: rows.length },
    });
    return rows;
  }

  @Cron('15 8 * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    waitForCompletion: true,
  })
  async sendRetirementReminders() {
    return this.advisoryLock.runWithLock(
      'offboarding:retirement-reminders',
      async () => {
        const today = payrollBusinessDate();
        const rows = await this.dataSource.query<
          {
            company_id: number;
            employee_id: number;
            company_user_id: number;
            expected_date: string;
            milestone: string;
          }[]
        >(
          `WITH candidates AS (${retirementCandidates}), reminders AS (
          SELECT DISTINCT ON (c.company_id, c.employee_id) c.company_id, c.employee_id, c.company_user_id,
                 c.expected_date, CASE WHEN c.expected_date > $1::date THEN 'upcoming' ELSE 'due' END AS milestone
            FROM candidates c JOIN company_users m ON m.id = c.company_user_id AND m.company_id = c.company_id
           WHERE m.status = 'active' AND c.expected_date BETWEEN $1::date - 7 AND $1::date + c.notice_days
           ORDER BY c.company_id, c.employee_id, c.expected_date
        ) SELECT r.*, r.expected_date::text FROM reminders r
           WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.company_id = r.company_id
              AND n.receiver_company_user_id = r.company_user_id
              AND n.dedupe_key = concat_ws(':', 'retirement', r.employee_id, r.expected_date, r.milestone))`,
          [today],
        );
        const managed = new Map<number, boolean>();
        let sent = 0;
        for (const row of rows) {
          if (!managed.has(row.company_id)) {
            managed.set(
              row.company_id,
              await this.automation.isManaged(
                row.company_id,
                'hr.offboarding.retirement_due',
              ),
            );
          }
          if (managed.get(row.company_id)) continue;
          await this.notifications.createAndPush({
            company_id: row.company_id,
            receiver_company_user_id: row.company_user_id,
            title: 'Retirement planning reminder',
            message: `The expected retirement date under your company policy is ${row.expected_date}. Contact HR to review your employment and pension records.`,
            related_module: 'OFFBOARDING',
            entity_type: 'RETIREMENT_PLANNING',
            entity_id: row.employee_id,
            event_key: 'hr.offboarding.retirement_due',
            recipient_type: 'EMPLOYEE',
            action_url: '/dashboard/me/employment',
            dedupe_key: `retirement:${row.employee_id}:${row.expected_date}:${row.milestone}`,
          });
          sent++;
        }
        return sent;
      },
    );
  }

  private async policyCompany(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    const scoped = narrowActorToPermissions(actor, [policyPermission]);
    if ((await this.access.getAccessibleEmployeeIds(scoped)) !== null) {
      throw new ForbiddenException(
        'Company-wide scope is required for retirement policies.',
      );
    }
    return company;
  }

  private async policy(manager: EntityManager, company: number, id: number) {
    const [row] = await manager.query<RetirementPolicy[]>(
      `SELECT *, effective_from::text, effective_to::text FROM offboarding_retirement_policies
        WHERE company_id = $1 AND id = $2`,
      [company, id],
    );
    if (!row) throw new NotFoundException('Retirement policy not found.');
    return row;
  }
}
