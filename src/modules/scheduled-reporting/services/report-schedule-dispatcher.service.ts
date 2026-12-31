import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { PAYROLL_REGISTER } from '../../analytics/services/payroll-reporting-period';
import { ReportExecution } from '../entities/report-execution.entity';
import { ReportSchedule } from '../entities/report-schedule.entity';
import { ReportTemplate } from '../entities/report-template.entity';
import { ReportEmailDeliveryStatusEnum } from '../enums/report-email-delivery-status.enum';
import { ReportExecutionSourceEnum } from '../enums/report-execution-source.enum';
import { ReportExecutionStatusEnum } from '../enums/report-execution-status.enum';
import { computeNextScheduleRunAt } from '../utils/report-schedule-next-run.util';
import {
  resolveReportDateRange,
  resolveScheduledPayrollRange,
} from '../utils/report-date-range.util';
import { ReportAccessService } from './report-access.service';

export const REPORT_SCHEDULE_DISPATCH_LOCK_KEY =
  'scheduled-reporting:schedule-dispatch';

// Provisioned for every company by the system, so they start without an owner.
const SYSTEM_REPORT_CODES = ['MORNING_ATTENDANCE', 'END_OF_DAY_ATTENDANCE'];

@Injectable()
export class ReportScheduleDispatcherService {
  private readonly logger = new Logger(ReportScheduleDispatcherService.name);

  constructor(
    @InjectRepository(ReportSchedule)
    private readonly scheduleRepository: Repository<ReportSchedule>,
    @InjectRepository(ReportTemplate)
    private readonly templateRepository: Repository<ReportTemplate>,
    @InjectRepository(ReportExecution)
    private readonly executionRepository: Repository<ReportExecution>,
    private readonly advisoryLockService: PostgresAdvisoryLockService,
    private readonly reportAccess: ReportAccessService,
  ) {}

  @Interval(60000)
  async dispatch(): Promise<void> {
    await this.advisoryLockService.runWithLock(
      REPORT_SCHEDULE_DISPATCH_LOCK_KEY,
      async () => this.processDueSchedules(),
    );
  }

  private async processDueSchedules(): Promise<void> {
    const now = new Date();
    const schedules = await this.scheduleRepository.find({
      where: {
        isActive: true,
        company: { status: 'active' },
        nextRunAt: LessThanOrEqual(now),
      },
      relations: ['weekdays'],
      order: { nextRunAt: 'ASC' },
      take: 20,
    });

    for (const schedule of schedules) {
      try {
        await this.runSchedule(schedule, now);
      } catch (error) {
        this.logger.warn(
          `Failed to dispatch report schedule ${schedule.id}: ${(error as Error).message}`,
        );
      }
    }
  }

  private async runSchedule(
    schedule: ReportSchedule,
    now: Date,
  ): Promise<void> {
    if (schedule.nextRunAt && (schedule.startDate || schedule.endDate)) {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: schedule.timezone || 'Africa/Dar_es_Salaam',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(schedule.nextRunAt);
      const part = (name: string) =>
        parts.find((value) => value.type === name)?.value;
      const localDate = `${part('year')}-${part('month')}-${part('day')}`;
      if (
        (schedule.startDate && localDate < schedule.startDate) ||
        (schedule.endDate && localDate > schedule.endDate)
      ) {
        schedule.nextRunAt = this.computeNextRunAt(schedule, now);
        await this.scheduleRepository.save(schedule);
        return;
      }
    }
    const template = await this.templateRepository.findOne({
      where: { id: schedule.templateId, companyId: schedule.companyId },
      relations: { reportDefinition: true },
    });

    if (!template || !template.isActive) {
      schedule.nextRunAt = this.computeNextRunAt(schedule, now);
      await this.scheduleRepository.save(schedule);
      return;
    }

    // Identify the due occurrence, not the dispatch date. A delayed retry of
    // the same occurrence must deduplicate even across midnight, while two
    // separate occurrences on the same date must not suppress each other.
    if (!schedule.nextRunAt) {
      throw new Error('Due report schedule has no next execution time');
    }
    const idempotencyKey = `schedule-${schedule.id}-${schedule.nextRunAt.toISOString()}`;

    const existing = await this.executionRepository.findOne({
      where: { idempotencyKey },
    });

    if (!existing) {
      const dateRange =
        template.reportDefinition?.reportCode === PAYROLL_REGISTER
          ? await resolveScheduledPayrollRange(
              this.templateRepository,
              schedule.companyId,
              template.dateRangeStrategy,
              schedule.scheduleType,
              schedule.nextRunAt,
              schedule.timezone,
              template.reportFilters ?? {},
            )
          : resolveReportDateRange(
              template.dateRangeStrategy,
              schedule.scheduleType,
              schedule.nextRunAt,
              schedule.timezone,
            );
      await this.executionRepository.save(
        this.executionRepository.create({
          companyId: schedule.companyId,
          templateId: template.id,
          scheduleId: schedule.id,
          reportDefinitionId: template.reportDefinitionId,
          smtpConfigurationId: template.smtpConfigurationId,
          source: ReportExecutionSourceEnum.SCHEDULER,
          status: ReportExecutionStatusEnum.PENDING,
          emailDeliveryStatus: ReportEmailDeliveryStatusEnum.PENDING,
          idempotencyKey,
          reportDateFrom: dateRange.dateFrom,
          reportDateTo: dateRange.dateTo,
          appliedFilters: {
            ...(template.reportFilters ?? {}),
            date_from: dateRange.dateFrom,
            date_to: dateRange.dateTo,
          },
          executionMetadata: {
            requestedOutputFormat: template.outputFormat,
          },
          maxRetryAttempts: schedule.maxRetryAttempts,
          triggeredByCompanyUserId: await this.resolveOwnerId(
            schedule,
            template,
          ),
        }),
      );
    }

    schedule.lastRunAt = now;
    schedule.nextRunAt = this.computeNextRunAt(schedule, now);
    await this.scheduleRepository.save(schedule);
  }

  private async resolveOwnerId(
    schedule: ReportSchedule,
    template: ReportTemplate,
  ): Promise<number | null> {
    const ownerId =
      schedule.updatedByCompanyUserId ?? schedule.createdByCompanyUserId;
    const reportCode = template.reportDefinition?.reportCode;
    if (ownerId || !reportCode || !SYSTEM_REPORT_CODES.includes(reportCode)) {
      return ownerId ?? null;
    }
    return this.reportAccess.findAuthorizedMemberId(
      schedule.companyId,
      reportCode,
    );
  }

  private computeNextRunAt(schedule: ReportSchedule, from: Date): Date | null {
    return computeNextScheduleRunAt(
      {
        scheduleType: schedule.scheduleType,
        executionTime: schedule.executionTime,
        timezone: schedule.timezone,
        dayOfMonth: schedule.dayOfMonth,
        weekdays: schedule.weekdays?.map((weekday) => weekday.weekday) ?? [],
        startDate: schedule.startDate,
        endDate: schedule.endDate,
      },
      from,
    );
  }
}
