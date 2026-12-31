jest.mock('./attendance-recalculation.service', () => ({
  AttendanceRecalculationService: class AttendanceRecalculationService {},
}));

import { Repository } from 'typeorm';
import { AttendanceProcessingCronService } from './attendance-processing-cron.service';
import { HikvisionAttendanceLog } from '../../../hikvision/entities/hikvision-attendance-log.entity';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { AttendanceEventIngestionService } from './attendance-event-ingestion.service';
import { AttendanceRecalculationService } from './attendance-recalculation.service';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { AttendanceCleanupSettingsService } from './attendance-cleanup-settings.service';
import { AttendanceAuxiliaryCleanupService } from './attendance-auxiliary-cleanup.service';
import { AttendanceCleanupMonitorService } from './attendance-cleanup-monitor.service';

describe('AttendanceProcessingCronService', () => {
  let service: AttendanceProcessingCronService;
  let rawLogRepository: { findOne: jest.Mock; find: jest.Mock };
  let devicePull: { syncAttendance: jest.Mock };
  let dailySummaryService: {
    reconcileScheduledSummaries: jest.Mock;
    deletePreviousDayUnmatchedLogs: jest.Mock;
  };
  let eventIngestionService: { drainPendingMobilePunches: jest.Mock };
  let recalculationService: {
    processPendingJobs: jest.Mock;
    processDeviceLogs: jest.Mock;
    deletePreviousDaySuccessfulJobs: jest.Mock;
  };
  let advisoryLockService: { runWithLock: jest.Mock };
  let cleanupSettings: { enabledCompanies: jest.Mock; get: jest.Mock };
  let cleanupMonitor: {
    record: jest.Mock;
    needsRecovery: jest.Mock;
    assertReady: jest.Mock;
  };
  let auxiliaryCleanup: {
    deleteExpiredSignInRequests: jest.Mock;
    deleteCompletedNotificationQueueEntries: jest.Mock;
    deleteCompletedImportQueueEntries: jest.Mock;
  };
  const originalEnv = {
    ATTENDANCE_PROCESSING_ENABLED: process.env.ATTENDANCE_PROCESSING_ENABLED,
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 5, 22, 9, 5, 0));

    process.env.ATTENDANCE_PROCESSING_ENABLED = 'true';

    rawLogRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn(),
    };
    devicePull = { syncAttendance: jest.fn().mockResolvedValue(undefined) };
    dailySummaryService = {
      reconcileScheduledSummaries: jest.fn().mockResolvedValue(undefined),
      deletePreviousDayUnmatchedLogs: jest.fn().mockResolvedValue(2),
    };
    eventIngestionService = {
      drainPendingMobilePunches: jest.fn().mockResolvedValue({
        selected: 0,
        processed: 0,
        failed: 0,
      }),
    };
    recalculationService = {
      processDeviceLogs: jest
        .fn()
        .mockResolvedValue({ jobId: 7, status: 'SUCCESS' }),
      processPendingJobs: jest.fn().mockResolvedValue(undefined),
      deletePreviousDaySuccessfulJobs: jest.fn().mockResolvedValue(3),
    };
    advisoryLockService = {
      runWithLock: jest.fn(
        async (_key: string, callback: () => Promise<unknown>) => ({
          acquired: true,
          result: await callback(),
        }),
      ),
    };
    cleanupSettings = {
      enabledCompanies: jest.fn().mockResolvedValue([3]),
      get: jest
        .fn()
        .mockResolvedValue({ recalculationJobs: true, unmatchedLogs: true }),
    };
    auxiliaryCleanup = {
      deleteExpiredSignInRequests: jest.fn().mockResolvedValue(1),
      deleteCompletedNotificationQueueEntries: jest.fn().mockResolvedValue(1),
      deleteCompletedImportQueueEntries: jest.fn().mockResolvedValue(1),
    };
    cleanupMonitor = {
      record: jest.fn().mockResolvedValue(undefined),
      needsRecovery: jest.fn().mockResolvedValue(true),
      assertReady: jest.fn().mockResolvedValue(undefined),
    };

    service = new AttendanceProcessingCronService(
      rawLogRepository as unknown as Repository<HikvisionAttendanceLog>,
      dailySummaryService as unknown as AttendanceDailySummaryService,
      eventIngestionService as unknown as AttendanceEventIngestionService,
      recalculationService as unknown as AttendanceRecalculationService,
      advisoryLockService as unknown as PostgresAdvisoryLockService,
      cleanupSettings as unknown as AttendanceCleanupSettingsService,
      auxiliaryCleanup as unknown as AttendanceAuxiliaryCleanupService,
      cleanupMonitor as unknown as AttendanceCleanupMonitorService,
      { applyDueEdits: jest.fn() } as never,
      devicePull as never,
      {
        activeClocks: jest.fn().mockResolvedValue([
          { companyId: 3, date: '2026-06-22' },
          { companyId: 4, date: '2026-06-21' },
        ]),
      } as never,
    );
  });

  afterEach(() => {
    jest.useRealTimers();

    if (originalEnv.ATTENDANCE_PROCESSING_ENABLED === undefined) {
      delete process.env.ATTENDANCE_PROCESSING_ENABLED;
    } else {
      process.env.ATTENDANCE_PROCESSING_ENABLED =
        originalEnv.ATTENDANCE_PROCESSING_ENABLED;
    }
  });

  it('runs unmatched log cleanup for the configured company under a lock', async () => {
    await service.cleanUpUnmatchedLogs();
    expect(advisoryLockService.runWithLock).toHaveBeenCalledWith(
      'attendance:cleanup:unmatchedLogs',
      expect.any(Function),
    );
    expect(
      dailySummaryService.deletePreviousDayUnmatchedLogs,
    ).toHaveBeenCalledWith(3);
  });

  it('runs only the enabled auxiliary cleanup for each company', async () => {
    cleanupSettings.get.mockResolvedValue({
      expiredSignInRequests: true,
      notificationQueue: false,
      importQueue: false,
    });
    await service.cleanUpAuxiliaryRecords();
    expect(auxiliaryCleanup.deleteExpiredSignInRequests).toHaveBeenCalledWith(
      3,
    );
    expect(
      auxiliaryCleanup.deleteCompletedNotificationQueueEntries,
    ).not.toHaveBeenCalled();
    expect(
      auxiliaryCleanup.deleteCompletedImportQueueEntries,
    ).not.toHaveBeenCalled();
  });

  it('cleans only companies whose settings still enable the cleanup', async () => {
    cleanupSettings.enabledCompanies.mockResolvedValue([3, 4]);
    cleanupSettings.get.mockImplementation(async (companyId: number) => ({
      recalculationJobs: companyId === 3,
      unmatchedLogs: false,
    }));
    await service.cleanUpRecalculationJobs();
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).toHaveBeenCalledTimes(1);
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).toHaveBeenCalledWith(3);
  });

  it('skips unmatched log cleanup without a configured company', async () => {
    cleanupSettings.enabledCompanies.mockResolvedValue([]);
    await service.cleanUpUnmatchedLogs();
    expect(
      dailySummaryService.deletePreviousDayUnmatchedLogs,
    ).not.toHaveBeenCalled();
  });

  it('runs recalculation cleanup under an advisory lock', async () => {
    await service.cleanUpRecalculationJobs();
    expect(advisoryLockService.runWithLock).toHaveBeenCalledWith(
      'attendance:cleanup:recalculationJobs',
      expect.any(Function),
    );
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).toHaveBeenCalledWith(3);
  });

  it('recovers a missed run and records its scheduled date', async () => {
    cleanupSettings.get.mockResolvedValue({ recalculationJobs: true });
    await service.recoverMissedCleanups();
    expect(cleanupMonitor.needsRecovery).toHaveBeenCalledWith(
      3,
      'recalculationJobs',
      '2026-06-21',
    );
    expect(cleanupMonitor.record).toHaveBeenCalledWith(
      3,
      'recalculationJobs',
      '2026-06-21',
      3,
    );
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).toHaveBeenCalledWith(3, '2026-06-21');
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).toHaveBeenCalledTimes(1);
  });

  it('does not rerun a cleanup already recovered', async () => {
    cleanupSettings.get.mockResolvedValue({ recalculationJobs: true });
    cleanupMonitor.needsRecovery.mockResolvedValue(false);
    await service.recoverMissedCleanups();
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).not.toHaveBeenCalled();
  });

  it('skips cleanup when no company is configured', async () => {
    cleanupSettings.enabledCompanies.mockResolvedValue([]);
    await service.cleanUpRecalculationJobs();
    expect(
      recalculationService.deletePreviousDaySuccessfulJobs,
    ).not.toHaveBeenCalled();
  });

  it('recovers older device events in tenant batches before the no-punch pass', async () => {
    rawLogRepository.findOne.mockResolvedValue({ id: 13 });
    rawLogRepository.find.mockResolvedValue([
      {
        id: 12,
        companyId: 2,
        eventTime: new Date('2026-06-20T22:00:00Z'),
        sourceTimezone: 'Africa/Dar_es_Salaam',
      },
      {
        id: 13,
        companyId: 4,
        eventTime: new Date('2026-06-22T01:00:00Z'),
        sourceTimezone: 'America/New_York',
      },
    ]);
    await service.runIncrementalProcessing();
    expect(devicePull.syncAttendance).toHaveBeenCalledTimes(1);
    expect(recalculationService.processDeviceLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 2,
        dateFrom: '2026-06-20',
        dateTo: '2026-06-21',
        rawLogIds: [12],
      }),
    );
    expect(recalculationService.processDeviceLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 4,
        dateFrom: '2026-06-20',
        dateTo: '2026-06-21',
        rawLogIds: [13],
      }),
    );
    expect(
      eventIngestionService.drainPendingMobilePunches,
    ).toHaveBeenCalledTimes(1);
    expect(recalculationService.processPendingJobs).toHaveBeenCalledWith(20);
    expect(
      dailySummaryService.reconcileScheduledSummaries,
    ).toHaveBeenCalledTimes(1);
  });

  it('still recalculates scheduled records after an ingestion error', async () => {
    eventIngestionService.drainPendingMobilePunches.mockRejectedValue(
      new Error('Mobile queue unavailable'),
    );
    await service.runIncrementalProcessing();
    expect(recalculationService.processPendingJobs).toHaveBeenCalledWith(20);
    expect(
      dailySummaryService.reconcileScheduledSummaries,
    ).toHaveBeenCalledTimes(1);
  });

  it('skips incremental execution when the distributed lock is held elsewhere', async () => {
    advisoryLockService.runWithLock.mockResolvedValue({ acquired: false });
    await service.runIncrementalProcessing();
    expect(rawLogRepository.findOne).not.toHaveBeenCalled();
    expect(
      eventIngestionService.drainPendingMobilePunches,
    ).not.toHaveBeenCalled();
  });
});
