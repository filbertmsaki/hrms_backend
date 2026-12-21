import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { HikvisionAttendanceLog } from '../../../hikvision/entities/hikvision-attendance-log.entity';
import { HikvisionAttendancePullService } from '../../../hikvision/hikvision-attendance-pull.service';
import { AttendanceRecalculationService } from './attendance-recalculation.service';
import { AttendanceAuxiliaryCleanupService } from './attendance-auxiliary-cleanup.service';
import { AttendanceCleanupMonitorService } from './attendance-cleanup-monitor.service';
import {
  AttendanceCleanupSettingsService,
  AttendanceCleanupSettings,
} from './attendance-cleanup-settings.service';
import { addDaysToDateOnly, formatDateInTimeZone } from '../../shared/hr.utils';
import { AttendanceProcessingJobStatusEnum } from './enums/attendance-processing-job-status.enum';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { AttendanceEventIngestionService } from './attendance-event-ingestion.service';
import { WorkforceConfigurationVersionsService } from './workforce-configuration-versions.service';
import { AttendanceRawLogProcessingStatusEnum } from './enums/attendance-raw-log-processing-status.enum';

@Injectable()
export class AttendanceProcessingCronService {
  private readonly logger = new Logger(AttendanceProcessingCronService.name);

  constructor(
    @InjectRepository(HikvisionAttendanceLog)
    private readonly rawLogRepository: Repository<HikvisionAttendanceLog>,
    private readonly dailySummaryService: AttendanceDailySummaryService,
    private readonly eventIngestionService: AttendanceEventIngestionService,
    private readonly recalculationService: AttendanceRecalculationService,
    private readonly advisoryLockService: PostgresAdvisoryLockService,
    private readonly cleanupSettings: AttendanceCleanupSettingsService,
    private readonly auxiliaryCleanup: AttendanceAuxiliaryCleanupService,
    private readonly cleanupMonitor: AttendanceCleanupMonitorService,
    private readonly configurationVersions: WorkforceConfigurationVersionsService,
    private readonly devicePull: HikvisionAttendancePullService,
  ) {}

  @Cron(process.env.ATTENDANCE_INCREMENTAL_CRON || '*/2 * * * *', {
    waitForCompletion: true,
  })
  async runIncrementalProcessing() {
    if (!this.isEnabled()) {
      return;
    }

    const execution = await this.advisoryLockService.runWithLock(
      'attendance:incremental-processing',
      async () => {
        await this.executeIncrementalProcessing();
      },
    );

    if (!execution.acquired) {
      this.logger.debug(
        'Attendance incremental processing is already running on another application instance.',
      );
    }
  }

  @Cron(process.env.ATTENDANCE_RECALCULATION_CRON || '*/5 * * * *')
  async processPendingRecalculationJobs() {
    if (!this.isEnabled()) {
      return;
    }

    const execution = await this.advisoryLockService.runWithLock(
      'attendance:recalculation-jobs',
      async () => {
        await this.recalculationService.processPendingJobs(20);
      },
    );

    if (!execution.acquired) {
      this.logger.debug(
        'Attendance recalculation jobs are already running on another application instance.',
      );
    }
  }

  @Cron('0 59 23 * * *', { timeZone: 'Africa/Dar_es_Salaam' })
  async cleanUpRecalculationJobs() {
    await this.runCompanyCleanup('recalculationJobs', (companyId) =>
      this.recalculationService.deletePreviousDaySuccessfulJobs(companyId),
    );
  }

  @Cron('*/15 * * * *')
  async generateUpcomingAttendancePlans() {
    if (!this.isEnabled()) return;
    await this.advisoryLockService.runWithLock(
      'attendance:daily-plans',
      async () => {
        await this.configurationVersions.applyDueEdits();
        await this.dailySummaryService.generateUpcomingDailyPlans();
      },
    );
  }

  @Cron('0 59 23 * * *', { timeZone: 'Africa/Dar_es_Salaam' })
  async cleanUpUnmatchedLogs() {
    await this.runCompanyCleanup('unmatchedLogs', (companyId) =>
      this.dailySummaryService.deletePreviousDayUnmatchedLogs(companyId),
    );
  }

  @Cron('0 59 23 * * *', { timeZone: 'Africa/Dar_es_Salaam' })
  async cleanUpAuxiliaryRecords() {
    await this.runCompanyCleanup('expiredSignInRequests', (companyId) =>
      this.auxiliaryCleanup.deleteExpiredSignInRequests(companyId),
    );
    await this.runCompanyCleanup('notificationQueue', (companyId, settings) =>
      this.auxiliaryCleanup.deleteCompletedNotificationQueueEntries(
        companyId,
        settings.queueRetentionDays,
      ),
    );
    await this.runCompanyCleanup('importQueue', (companyId, settings) =>
      this.auxiliaryCleanup.deleteCompletedImportQueueEntries(
        companyId,
        settings.queueRetentionDays,
      ),
    );
  }

  @Cron('0 */15 * * * *', { timeZone: 'Africa/Dar_es_Salaam' })
  async recoverMissedCleanups() {
    await this.runCompanyCleanup(
      'recalculationJobs',
      (id, _settings, date) =>
        this.recalculationService.deletePreviousDaySuccessfulJobs(id, date),
      true,
    );
    await this.runCompanyCleanup(
      'unmatchedLogs',
      (id, _settings, date) =>
        this.dailySummaryService.deletePreviousDayUnmatchedLogs(id, date),
      true,
    );
    await this.runCompanyCleanup(
      'expiredSignInRequests',
      (id) => this.auxiliaryCleanup.deleteExpiredSignInRequests(id),
      true,
    );
    await this.runCompanyCleanup(
      'notificationQueue',
      (id, settings) =>
        this.auxiliaryCleanup.deleteCompletedNotificationQueueEntries(
          id,
          settings.queueRetentionDays,
        ),
      true,
    );
    await this.runCompanyCleanup(
      'importQueue',
      (id, settings) =>
        this.auxiliaryCleanup.deleteCompletedImportQueueEntries(
          id,
          settings.queueRetentionDays,
        ),
      true,
    );
  }

  private async runCompanyCleanup(
    key: Exclude<keyof AttendanceCleanupSettings, 'queueRetentionDays'>,
    cleanup: (
      companyId: number,
      settings: AttendanceCleanupSettings,
      scheduledDate: string | undefined,
    ) => Promise<number>,
    recovery = false,
  ) {
    const localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Dar_es_Salaam',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const dueDate = recovery
      ? new Date(new Date(`${localDate}T00:00:00Z`).getTime() - 86400000)
          .toISOString()
          .slice(0, 10)
      : localDate;
    const execution = await this.advisoryLockService.runWithLock(
      'attendance:cleanup:' + key,
      async () => {
        await this.cleanupMonitor.assertReady();
        for (const companyId of await this.cleanupSettings.enabledCompanies(
          key,
        )) {
          try {
            const settings = await this.cleanupSettings.get(companyId);
            if (!settings[key]) continue;
            if (
              recovery &&
              !(await this.cleanupMonitor.needsRecovery(
                companyId,
                key,
                dueDate,
              ))
            )
              continue;
            const deleted = await cleanup(
              companyId,
              settings,
              recovery ? dueDate : undefined,
            );
            await this.cleanupMonitor.record(companyId, key, dueDate, deleted);
            this.logger.log(
              'Attendance cleanup ' +
                key +
                ' deleted ' +
                deleted +
                ' record(s) for company ' +
                companyId,
            );
          } catch (error) {
            try {
              await this.cleanupMonitor.record(
                companyId,
                key,
                dueDate,
                0,
                (error as Error).message,
              );
            } catch (historyError) {
              this.logger.error(
                `Could not record cleanup failure: ${(historyError as Error).message}`,
              );
            }
            this.logger.error(
              'Attendance cleanup ' +
                key +
                ' failed for company ' +
                companyId +
                ': ' +
                (error as Error).message,
            );
          }
        }
      },
    );
    if (!execution.acquired)
      this.logger.debug(
        'Attendance cleanup ' +
          key +
          ' is already running on another instance.',
      );
  }

  private isEnabled() {
    const value = String(
      process.env.ATTENDANCE_PROCESSING_ENABLED ?? 'true',
    ).toLowerCase();
    return value !== 'false' && value !== '0' && value !== 'no';
  }

  private async executeIncrementalProcessing() {
    const stages: Array<[string, () => Promise<unknown>]> = [
      [
        'scheduled configuration',
        () => this.configurationVersions.applyDueEdits(),
      ],
      ['device pull', () => this.devicePull.syncAttendance()],
      ['device logs', () => this.recoverDeviceLogs()],
      [
        'mobile punches',
        () => this.eventIngestionService.drainPendingMobilePunches(),
      ],
      ['recalculation jobs', () => this.processPendingRecalculationJobs()],
      [
        'daily summaries',
        () => this.dailySummaryService.reconcileScheduledSummaries(),
      ],
    ];
    for (const [stage, run] of stages) {
      try {
        await run();
      } catch (error) {
        this.logger.error(
          `Attendance cron failed during ${stage}: ${(error as Error).message}`,
        );
      }
    }
  }

  private async recoverDeviceLogs() {
    const configured = Number(
      process.env.ATTENDANCE_RAW_EVENT_BATCH_SIZE ?? 500,
    );
    const batchSize =
      Number.isSafeInteger(configured) && configured > 0 ? configured : 500;
    const statuses = [
      AttendanceRawLogProcessingStatusEnum.PENDING,
      AttendanceRawLogProcessingStatusEnum.FAILED,
    ];
    const outstanding = [
      { processingStatus: In(statuses) },
      {
        processingStatus:
          AttendanceRawLogProcessingStatusEnum.UNMATCHED_EMPLOYEE,
        processedAt: IsNull(),
      },
    ];
    let cursor = 0;
    const newest = await this.rawLogRepository.findOne({
      where: outstanding,
      order: { id: 'DESC' },
      select: { id: true },
    });
    if (!newest) return;

    while (cursor < newest.id) {
      const rows = await this.rawLogRepository.find({
        select: {
          id: true,
          companyId: true,
          eventTime: true,
          sourceTimezone: true,
        },
        where: outstanding.map((filter) => ({
          ...filter,
          id: MoreThan(cursor),
        })),
        order: { id: 'ASC' },
        take: batchSize,
      });
      if (!rows.length) break;
      cursor = rows.at(-1)!.id;
      const byCompany = new Map<
        number,
        { ids: number[]; from: string; to: string }
      >();
      for (const row of rows) {
        if (row.id > newest.id) break;
        const day = formatDateInTimeZone(
          row.eventTime,
          row.sourceTimezone ?? undefined,
        );
        const batch = byCompany.get(row.companyId) ?? {
          ids: [],
          from: day,
          to: day,
        };
        batch.ids.push(row.id);
        if (day < batch.from) batch.from = day;
        if (day > batch.to) batch.to = day;
        byCompany.set(row.companyId, batch);
      }
      for (const [companyId, batch] of byCompany) {
        try {
          const result = await this.recalculationService.processDeviceLogs({
            companyId,
            dateFrom: addDaysToDateOnly(batch.from, -1),
            dateTo: batch.to,
            rawLogIds: batch.ids,
            metadata: { source: 'attendance_cron' },
          });
          if (result.status !== AttendanceProcessingJobStatusEnum.SUCCESS) {
            this.logger.warn(
              `Attendance device log recovery job ${result.jobId} failed for company ${companyId}: ${result.error}`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Attendance device log recovery failed for company ${companyId}: ${(error as Error).message}`,
          );
        }
      }
    }
  }
}
