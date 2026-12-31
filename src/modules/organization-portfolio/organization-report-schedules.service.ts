import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../common/database/postgres-advisory-lock.service';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { OrganizationWorkforceExportFormat } from '../companies/dtos/organization-workforce-report.dto';
import { ReportScheduleTypeEnum } from '../scheduled-reporting/enums/report-schedule-type.enum';
import { ReportWeekdayEnum } from '../scheduled-reporting/enums/report-weekday.enum';
import { ReportTemplateDateRangeStrategyEnum } from '../scheduled-reporting/enums/report-template-date-range-strategy.enum';
import { computeNextScheduleRunAt } from '../scheduled-reporting/utils/report-schedule-next-run.util';
import { resolveReportDateRange } from '../scheduled-reporting/utils/report-date-range.util';
import { SecurityEventsService } from '../security/security-events.service';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { OrganizationPortfolioAccess } from './organization-portfolio-access.service';
import {
  OrganizationPortfolioReports,
  type PortfolioSnapshot,
} from './organization-portfolio-reports.service';
import type {
  OrganizationReportScheduleDto,
  PortfolioKind,
} from './organization-portfolio.dto';

type Schedule = {
  id: number;
  organization_id: number;
  owner_user_id: number | null;
  title: string;
  report_kind: PortfolioKind;
  company_ids: number[];
  recipient_ids: number[];
  frequency: OrganizationReportScheduleDto['frequency'];
  execution_time: string;
  timezone: string;
  approval_reference: string;
  next_run_at: Date;
  active: boolean;
};
type Delivery = Pick<
  Schedule,
  'report_kind' | 'company_ids' | 'owner_user_id' | 'title'
> & {
  id: number;
  period_from: string;
  period_to: string;
  occurrence: Date;
};

const namedFields = `s.id,s.title,s.report_kind,s.company_ids,s.recipient_ids,s.frequency,s.execution_time,
  s.timezone,s.approval_reference,s.next_run_at,s.active`;
const deliveryFields = `d.id,s.title,s.report_kind,s.company_ids,s.owner_user_id,d.period_from::text,d.period_to::text,d.occurrence`;

@Injectable()
export class OrganizationReportSchedules {
  private readonly logger = new Logger(OrganizationReportSchedules.name);

  constructor(
    private readonly db: DataSource,
    private readonly locks: PostgresAdvisoryLockService,
    private readonly access: OrganizationPortfolioAccess,
    private readonly reports: OrganizationPortfolioReports,
    private readonly events: SecurityEventsService,
  ) {}

  private next(
    schedule: Pick<Schedule, 'frequency' | 'execution_time' | 'timezone'>,
    from: Date,
  ) {
    const next = computeNextScheduleRunAt(
      {
        scheduleType: ReportScheduleTypeEnum[schedule.frequency],
        executionTime: schedule.execution_time,
        timezone: schedule.timezone,
        dayOfMonth: 1,
        weekdays: [ReportWeekdayEnum.MONDAY],
      },
      from,
    );
    if (!next)
      throw new BadRequestException('The selected recurrence has no next run.');
    return next;
  }

  async create(
    organizationId: number,
    actor: AuthenticatedUser,
    dto: OrganizationReportScheduleDto,
    context: AuditRequestContext,
  ) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: dto.timezone });
    } catch {
      throw new BadRequestException('Enter a valid IANA timezone.');
    }
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await this.access.require(
        manager,
        organizationId,
        actor,
        dto.company_ids,
        dto.report_kind,
        'schedule',
      );
      const emails = [
        ...new Set(
          (dto.recipient_emails ?? []).map((email) => email.toLowerCase()),
        ),
      ];
      const accounts = await manager.query<{ id: number }[]>(
        `SELECT id FROM users WHERE lower(email)=ANY($1::text[]) AND status='active' AND user_type='COMPANY_USER'`,
        [emails],
      );
      if (accounts.length !== emails.length)
        throw new ForbiddenException(
          'Every recipient needs current access to the complete report scope.',
        );
      const recipients = [
        ...new Set([actor.id, ...accounts.map(({ id }) => id)]),
      ];
      for (const id of recipients) {
        if (
          !(await this.canReceive(
            manager,
            organizationId,
            id,
            dto.company_ids,
            dto.report_kind,
          ))
        ) {
          throw new ForbiddenException(
            'Every recipient needs current access to the complete report scope.',
          );
        }
      }
      const [row] = await manager.query<Schedule[]>(
        `INSERT INTO organization_report_schedules(organization_id,owner_user_id,title,report_kind,company_ids,
          recipient_ids,frequency,execution_time,timezone,approval_reference,next_run_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [
          organizationId,
          actor.id,
          dto.title,
          dto.report_kind,
          dto.company_ids,
          recipients,
          dto.frequency,
          dto.execution_time,
          dto.timezone,
          dto.approval_reference,
          this.next(dto, new Date()),
        ],
      );
      await this.events.log(
        {
          eventType: SecurityEventType.ORGANIZATION_REPORT_SCHEDULE_CREATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          companyId: null,
          resourceType: 'organization_report_schedule',
          resourceId: row.id,
          context,
          reason: dto.approval_reference,
          newValues: {
            organization_id: organizationId,
            company_ids: dto.company_ids,
            recipient_ids: recipients,
            report_kind: dto.report_kind,
            frequency: dto.frequency,
          },
        },
        manager,
      );
      return row;
    });
  }

  list(organizationId: number, actor: AuthenticatedUser) {
    return this.db.query<Schedule[]>(
      `SELECT ${namedFields}, s.owner_user_id FROM organization_report_schedules s
       WHERE s.organization_id=$1 AND s.owner_user_id=$2 ORDER BY s.id DESC LIMIT 100`,
      [organizationId, actor.id],
    );
  }

  async pause(
    organizationId: number,
    id: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    return this.db.transaction(async (manager) => {
      const [row] = await manager.query<{ id: number; active: boolean }[]>(
        `SELECT id, active FROM organization_report_schedules WHERE organization_id=$1 AND id=$2 AND owner_user_id=$3 FOR UPDATE`,
        [organizationId, id, actor.id],
      );
      if (!row) throw new NotFoundException('Report schedule not found.');
      if (row.active) {
        await manager.query(
          'UPDATE organization_report_schedules SET active=false WHERE id=$1',
          [id],
        );
        await this.events.log(
          {
            eventType: SecurityEventType.ORGANIZATION_REPORT_SCHEDULE_PAUSED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor: {
              ...actor,
              companyId: undefined,
              companyMembershipId: undefined,
            },
            companyId: null,
            resourceType: 'organization_report_schedule',
            resourceId: id,
            newValues: { organization_id: organizationId },
            context,
          },
          manager,
        );
      }
      return { id, active: false };
    });
  }

  deliveries(organizationId: number, actor: AuthenticatedUser) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const rows = await manager.query<Delivery[]>(
        `SELECT ${deliveryFields} FROM organization_report_deliveries d JOIN organization_report_schedules s
           ON (s.organization_id,s.id)=(d.organization_id,d.schedule_id)
         WHERE d.organization_id=$1 AND $2=ANY(d.recipient_ids) AND d.status='READY' ORDER BY d.id DESC LIMIT 50`,
        [organizationId, actor.id],
      );
      const visible: Delivery[] = [];
      const checked = new Map<string, boolean>();
      for (const row of rows) {
        const key = `${row.owner_user_id}:${row.report_kind}:${row.company_ids.join(',')}`;
        let allowed = checked.get(key);
        if (allowed === undefined) {
          try {
            await this.authorizeDelivery(manager, organizationId, actor, row);
            allowed = true;
          } catch (error) {
            if (!(error instanceof ForbiddenException)) throw error;
            allowed = false;
          }
          checked.set(key, allowed);
        }
        if (allowed) visible.push(row);
      }
      return visible;
    });
  }

  download(
    organizationId: number,
    id: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
    format = OrganizationWorkforceExportFormat.CSV,
  ) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const [row] = await manager.query<
        (Delivery & { snapshot: PortfolioSnapshot })[]
      >(
        `SELECT ${deliveryFields},d.snapshot FROM organization_report_deliveries d JOIN organization_report_schedules s
           ON (s.organization_id,s.id)=(d.organization_id,d.schedule_id)
         WHERE d.organization_id=$1 AND d.id=$2 AND $3=ANY(d.recipient_ids) AND d.status='READY'`,
        [organizationId, id, actor.id],
      );
      if (!row) throw new NotFoundException('Report delivery not found.');
      await this.authorizeDelivery(manager, organizationId, actor, row);
      const file = await this.reports.exportSnapshot(row.snapshot, format);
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
          resourceType: 'organization_report_delivery',
          resourceId: id,
          metadata: {
            organization_id: organizationId,
            company_ids: row.company_ids,
            report_kind: row.report_kind,
          },
        },
        manager,
      );
      return file;
    });
  }

  private async authorizeDelivery(
    manager: EntityManager,
    organizationId: number,
    actor: AuthenticatedUser,
    row: Delivery,
  ) {
    if (row.owner_user_id === null)
      throw new ForbiddenException(
        'The report has no currently authorized owner.',
      );
    const owner = await this.access.activeAccount(manager, row.owner_user_id);
    await this.access.require(
      manager,
      organizationId,
      owner,
      row.company_ids,
      row.report_kind,
      'schedule',
    );
    await this.access.require(
      manager,
      organizationId,
      actor,
      row.company_ids,
      row.report_kind,
      'receive',
    );
  }

  private async canReceive(
    manager: EntityManager,
    organizationId: number,
    id: number,
    ids: number[],
    kind: PortfolioKind,
  ) {
    try {
      const recipient = await this.access.activeAccount(manager, id);
      await this.access.require(
        manager,
        organizationId,
        recipient,
        ids,
        kind,
        'receive',
      );
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  @Interval(60_000)
  async dispatch(now = new Date()) {
    await this.locks.runWithLock(
      'organization-reporting:schedules',
      async () => {
        const due = await this.db.query<{ id: number }[]>(
          'SELECT id FROM organization_report_schedules WHERE active AND next_run_at <= $1 ORDER BY next_run_at,id LIMIT 20',
          [now],
        );
        for (const { id } of due) {
          try {
            await this.runOccurrence(id, now);
          } catch (error) {
            this.logger.warn(
              `Group report schedule ${id} could not run. ${error instanceof Error ? error.name : 'Unknown error'}`,
            );
          }
        }
      },
    );
  }

  private runOccurrence(id: number, now: Date) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const [schedule] = await manager.query<Schedule[]>(
        'SELECT * FROM organization_report_schedules WHERE id=$1 AND active AND next_run_at<=$2 FOR UPDATE SKIP LOCKED',
        [id, now],
      );
      if (!schedule) return;
      const {
        organization_id: org,
        owner_user_id: ownerId,
        company_ids: companies,
        report_kind: kind,
      } = schedule;
      const interval = resolveReportDateRange(
        schedule.frequency === 'DAILY'
          ? ReportTemplateDateRangeStrategyEnum.PREVIOUS_DAY
          : null,
        ReportScheduleTypeEnum[schedule.frequency],
        schedule.next_run_at,
        schedule.timezone,
      );
      let snapshot: PortfolioSnapshot | null = null;
      let active = true;
      const recipients: number[] = [];
      try {
        if (ownerId === null)
          throw new ForbiddenException('The schedule has no owner.');
        const owner = await this.access.activeAccount(manager, ownerId);
        snapshot = await this.reports.build(
          manager,
          org,
          owner,
          kind,
          companies,
          interval.dateFrom,
          interval.dateTo,
          true,
        );
        for (const id of schedule.recipient_ids)
          if (await this.canReceive(manager, org, id, companies, kind))
            recipients.push(id);
        if (!recipients.length)
          throw new ForbiddenException(
            'No recipients have access to this occurrence.',
          );
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        snapshot = null;
        active = false;
      }
      await manager.query(
        `INSERT INTO organization_report_deliveries(organization_id,schedule_id,occurrence,
        period_from,period_to,recipient_ids,snapshot,status) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
        ON CONFLICT (schedule_id, occurrence) DO NOTHING`,
        [
          org,
          id,
          schedule.next_run_at,
          interval.dateFrom,
          interval.dateTo,
          recipients,
          snapshot ? JSON.stringify(snapshot) : null,
          snapshot ? 'READY' : 'ACCESS_REVOKED',
        ],
      );
      await manager.query(
        'UPDATE organization_report_schedules SET active=$2,next_run_at=$3 WHERE id=$1',
        [id, active, this.next(schedule, now)],
      );
    });
  }
}
