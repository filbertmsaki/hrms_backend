import { ForbiddenException, Logger } from '@nestjs/common';
jest.mock('./hikvision-access-control.service', () => ({
  HikvisionAccessControlService: class HikvisionAccessControlService {},
}));

jest.mock('./helpers/hikvision-helper.service', () => ({
  HikvisionHelperService: class HikvisionHelperService {},
}));

import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { AttendanceDevice } from '../access-control/attendance-devices/entities/attendance-device.entity';
import { HikvisionSyncLog } from '../access-control/hikvision-sync-logs/entity/hikvision-sync-log.entity';
import { AttendanceEmployeeResolverService } from '../hr/attendance/processing/attendance-employee-resolver.service';
import { AttendanceRecalculationService } from '../hr/attendance/processing/attendance-recalculation.service';
import { AttendanceProcessingJobStatusEnum } from '../hr/attendance/processing/enums/attendance-processing-job-status.enum';
import { Employee } from '../hr/employees/entities/employee.entity';
import { HikvisionAttendanceSyncService } from './hikvision-attendance-sync.service';
import { HikvisionAttendanceLog } from './entities/hikvision-attendance-log.entity';
import { HikvisionAttendanceSyncJob } from './entities/hikvision-attendance-sync-job.entity';
import { HikvisionAccessControlService } from './hikvision-access-control.service';
import { HikvisionHelperService } from './helpers/hikvision-helper.service';
import { HikvisionSyncJobData } from './hikvision-sync-job.constants';

interface HikvisionAttendanceSyncServiceInternals {
  applyAttendanceLogChanges(
    existing: Partial<HikvisionAttendanceLog>,
    mapped: { isEmployeeMapped: boolean },
  ): Promise<boolean>;
  isValidPunchEvent(event: Record<string, unknown>): boolean;
  persistAttendanceEvents(
    device: AttendanceDevice,
    events: Record<string, unknown>[],
  ): Promise<{
    received: number;
    validPunchRecords: number;
    skippedSystemEvents: number;
    created: number;
    skipped: number;
    failed: number;
    updated: number;
    unmappedEmployees: number;
    rawLogIds: number[];
  }>;
  buildAttendanceEventKey(
    deviceId: number,
    employeeNoString: string,
    time: Date,
    major: number,
    minor: number,
    serialNo: string | null,
    door: number,
  ): string;
  buildAttendanceSyncQueueJobId(
    syncJobId: number,
    companyId: number,
    deviceId: number,
    createdAt: Date,
  ): string;
  buildAutomaticSyncRange(
    device: AttendanceDevice,
    now: Date,
  ): { startTime: string; endTime: string } | null;
  doesQueueJobMatchAttendanceSyncRecord(
    syncJob: HikvisionAttendanceSyncJob,
    queueData: HikvisionSyncJobData,
  ): boolean;
  syncByCondition(
    companyId: number,
    device: AttendanceDevice,
    condition: Record<string, unknown>,
    options: Record<string, unknown>,
  ): Promise<{
    totalMatches: number;
    totalFetched: number;
    inserted: number;
    duplicatesSkipped: number;
    status: string;
  }>;
  resolveEmployeeMappings(
    companyId: number,
    deviceId: number,
    employeeNumbers: string[],
  ): Promise<Map<string, number>>;
  mapEventToRow(
    device: AttendanceDevice,
    item: Record<string, unknown>,
    employeeId: number | null,
  ): Record<string, unknown>;
}

describe('HikvisionAttendanceSyncService', () => {
  let service: HikvisionAttendanceSyncService;
  let internals: HikvisionAttendanceSyncServiceInternals;
  let attendanceLogRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
  };
  let attendanceEmployeeResolver: {
    resolveEmployeeId: jest.Mock;
  };
  let attendanceRecalculationService: {
    processDeviceLogs: jest.Mock;
  };
  let attendanceSyncJobRepository: { findOne: jest.Mock };
  let hikvisionHelper: { findHikvisionDeviceOrFail: jest.Mock };
  let jobAccess: { requireRequester: jest.Mock };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    attendanceLogRepository = {
      find: jest.fn(),
      findOne: jest.fn(),
      save: jest.fn().mockResolvedValue({ id: 99 }),
      create: jest.fn((value: Partial<HikvisionAttendanceLog>) => value),
    };
    attendanceEmployeeResolver = {
      resolveEmployeeId: jest.fn(),
    };
    attendanceRecalculationService = {
      processDeviceLogs: jest.fn(),
    };
    attendanceSyncJobRepository = { findOne: jest.fn() };
    hikvisionHelper = { findHikvisionDeviceOrFail: jest.fn() };
    jobAccess = { requireRequester: jest.fn().mockResolvedValue(undefined) };
    service = new HikvisionAttendanceSyncService(
      {} as Repository<AttendanceDevice>,
      attendanceLogRepository as unknown as Repository<HikvisionAttendanceLog>,
      {} as Repository<Employee>,
      attendanceSyncJobRepository as unknown as Repository<HikvisionAttendanceSyncJob>,
      {} as Repository<HikvisionSyncLog>,
      {} as Queue<HikvisionSyncJobData>,
      {} as HikvisionAccessControlService,
      hikvisionHelper as unknown as HikvisionHelperService,
      attendanceEmployeeResolver as unknown as AttendanceEmployeeResolverService,
      attendanceRecalculationService as unknown as AttendanceRecalculationService,
      { get: jest.fn().mockReturnValue(true) } as never,
      jobAccess as never,
      {
        runWithLock: async (_key: string, run: () => Promise<unknown>) => ({
          acquired: true,
          result: await run(),
        }),
      } as never,
    );
    internals = service as unknown as HikvisionAttendanceSyncServiceInternals;
  });

  it('returns an empty sync status for a device that has never queued an attendance sync', async () => {
    attendanceSyncJobRepository.findOne.mockResolvedValue(null);

    await expect(service.getLatestAttendanceSyncStatus(7, 44)).resolves.toEqual(
      { status: null },
    );
    expect(hikvisionHelper.findHikvisionDeviceOrFail).toHaveBeenCalledWith(
      7,
      44,
    );
  });

  it.each([false, true])(
    'pulls a multi-month range in bounded windows (second window fails: %s)',
    async (secondWindowFails) => {
      const device = { id: 44, companyId: 7, timezone: 'Africa/Dar_es_Salaam' };
      hikvisionHelper.findHikvisionDeviceOrFail.mockResolvedValue(device);
      attendanceRecalculationService.processDeviceLogs.mockResolvedValue({
        status: AttendanceProcessingJobStatusEnum.SUCCESS,
      });
      jest
        .spyOn(service as any, 'persistSyncLogSafe')
        .mockResolvedValue(undefined);
      const conditions: Array<{
        startTime: string;
        endTime: string;
        searchID: string;
        searchResultPosition: number;
      }> = [];
      jest
        .spyOn(service as any, 'requestAcsEventsWithRetry')
        .mockImplementation(
          (
            _companyId: number,
            _deviceId: number,
            payload: { AcsEventCond: (typeof conditions)[number] },
          ) => {
            const count = conditions.push(payload.AcsEventCond);
            if (secondWindowFails && count === 2)
              return { ok: false, status: 400 };
            return {
              ok: true,
              status: 200,
              parsed: {
                AcsEvent: {
                  responseStatusStrg: 'OK',
                  totalMatches: 1,
                  numOfMatches: 1,
                  InfoList: [{ id: count }],
                },
              },
            };
          },
        );
      jest
        .spyOn(internals, 'persistAttendanceEvents')
        .mockImplementation(async (_device, [event]) => ({
          received: 1,
          validPunchRecords: 1,
          skippedSystemEvents: 0,
          created: 1,
          skipped: 0,
          failed: 0,
          updated: 0,
          unmappedEmployees: 0,
          rawLogIds: [Number(event.id)],
        }));

      const result = await service.syncAttendanceByDateRangeForDeviceTimezone(
        7,
        44,
        '2026-08-01',
        '2026-10-04',
      );

      const expectedWindows = [
        ['2026-08-01T00:00:00+03:00', '2026-08-29T00:00:00+03:00'],
        ['2026-08-29T00:00:00+03:00', '2026-09-26T00:00:00+03:00'],
        ['2026-09-26T00:00:00+03:00', '2026-10-04T23:59:59+03:00'],
      ];
      expect(
        conditions.map(({ startTime, endTime }) => [startTime, endTime]),
      ).toEqual(
        secondWindowFails ? expectedWindows.slice(0, 2) : expectedWindows,
      );
      expect(
        conditions.every(
          ({ searchResultPosition }) => searchResultPosition === 0,
        ),
      ).toBe(true);
      expect(new Set(conditions.map(({ searchID }) => searchID)).size).toBe(
        conditions.length,
      );
      const fetched = secondWindowFails ? 1 : 3;
      expect(result).toMatchObject({
        status: secondWindowFails ? 'PARTIAL' : 'SUCCESS',
        recordsCreated: fetched,
        totalMatches: fetched,
      });
      if (secondWindowFails)
        expect(result.errorMessage).toContain(expectedWindows[1][0]);
      expect(
        attendanceRecalculationService.processDeviceLogs,
      ).toHaveBeenCalledTimes(1);
      expect(
        attendanceRecalculationService.processDeviceLogs,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          rawLogIds: secondWindowFails ? [1] : [1, 2, 3],
        }),
      );
    },
  );

  it('does not rewrite an already processed mapped event when sync no longer resolves its employee', async () => {
    const existing = {
      employeeId: 42,
      isEmployeeMapped: true,
      processedAt: new Date(),
    };
    await expect(
      internals.applyAttendanceLogChanges(existing, {
        isEmployeeMapped: false,
      }),
    ).resolves.toBe(false);
    expect(existing.employeeId).toBe(42);
    expect(attendanceLogRepository.save).not.toHaveBeenCalled();
  });

  it('keeps the device lock while a queued attendance sync has retries remaining', async () => {
    const syncJobRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 5,
        companyId: 7,
        deviceId: 44,
        requestedByCompanyUserId: null,
        syncStartTime: '2026-10-21T00:00:00+03:00',
        syncEndTime: '2026-10-21T23:59:59+03:00',
        activeJobKey: 'device-lock',
      }),
      save: jest.fn().mockImplementation((value) => Promise.resolve(value)),
    };
    Object.assign(service, {
      attendanceSyncJobRepository: syncJobRepository,
    });
    jest
      .spyOn(service, 'syncAttendance')
      .mockRejectedValue(new Error('temporary device outage'));

    await expect(
      service.runQueuedAttendanceSync(
        {
          companyId: 7,
          deviceId: 44,
          requestedByUserId: 9,
          requestedByCompanyUserId: null,
          requestedAt: '2026-10-22T00:00:00.000Z',
          attendanceSyncJobId: 5,
          attendanceStartTime: '2026-10-21T00:00:00+03:00',
          attendanceEndTime: '2026-10-21T23:59:59+03:00',
        },
        { attemptsMade: 0, attempts: 3 },
      ),
    ).rejects.toThrow('temporary device outage');

    const retryState = syncJobRepository.save.mock.calls.at(-1)?.[0];
    expect(retryState).toEqual(
      expect.objectContaining({
        id: 5,
        status: 'PENDING',
        errorMessage: 'Retry scheduled: temporary device outage',
      }),
    );
    expect(retryState).not.toHaveProperty('activeJobKey');
  });

  it('releases the device lock after the final queued attendance sync failure', async () => {
    const syncJobRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 5,
        companyId: 7,
        deviceId: 44,
        requestedByCompanyUserId: null,
        syncStartTime: '2026-10-21T00:00:00+03:00',
        syncEndTime: '2026-10-21T23:59:59+03:00',
        activeJobKey: 'device-lock',
      }),
      save: jest.fn().mockImplementation((value) => Promise.resolve(value)),
    };
    Object.assign(service, {
      attendanceSyncJobRepository: syncJobRepository,
    });
    jest
      .spyOn(service, 'syncAttendance')
      .mockRejectedValue(new Error('permanent device failure'));

    await expect(
      service.runQueuedAttendanceSync(
        {
          companyId: 7,
          deviceId: 44,
          requestedByUserId: 9,
          requestedByCompanyUserId: null,
          requestedAt: '2026-10-22T00:00:00.000Z',
          attendanceSyncJobId: 5,
          attendanceStartTime: '2026-10-21T00:00:00+03:00',
          attendanceEndTime: '2026-10-21T23:59:59+03:00',
        },
        { attemptsMade: 2, attempts: 3 },
      ),
    ).rejects.toThrow('permanent device failure');

    expect(syncJobRepository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: 5,
        activeJobKey: null,
        status: 'FAILED',
        errorMessage: 'permanent device failure',
      }),
    );
  });

  it('does not contact a device after the queued requester loses authorization', async () => {
    const syncJob = {
      id: 5,
      companyId: 7,
      deviceId: 44,
      status: 'PENDING',
      requestedByUserId: 9,
      requestedByCompanyUserId: 16,
      syncStartTime: '2026-10-21T00:00:00+03:00',
      syncEndTime: '2026-10-21T23:59:59+03:00',
    };
    const repository = {
      findOne: jest.fn().mockResolvedValue(syncJob),
      save: jest.fn().mockResolvedValue(syncJob),
    };
    Object.assign(service, { attendanceSyncJobRepository: repository });
    jobAccess.requireRequester.mockRejectedValue(
      new ForbiddenException('Access expired'),
    );
    const syncAttendance = jest.spyOn(service, 'syncAttendance');

    await expect(
      service.runQueuedAttendanceSync(
        {
          companyId: 7,
          deviceId: 44,
          attendanceSyncJobId: 5,
          requestedByUserId: 10,
          requestedByCompanyUserId: 17,
          requestedAt: '2026-10-21T00:00:00Z',
        },
        { attemptsMade: 0, attempts: 3 },
      ),
    ).rejects.toThrow('Access expired');
    expect(jobAccess.requireRequester).toHaveBeenCalledWith(syncJob);
    expect(syncAttendance).not.toHaveBeenCalled();
    expect(repository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 5, status: 'FAILED', activeJobKey: null }),
    );
  });

  it('skips anonymous unknown attendance events', () => {
    const result = internals.isValidPunchEvent({
      major: 5,
      minor: 21,
      time: '2026-06-26T12:03:16+03:00',
      employeeNoString: '',
      employeeNo: '',
      empNo: '',
      employeeId: '',
      cardNo: '',
      name: '',
      employeeName: '',
    });

    expect(result).toBe(false);
  });

  it('keeps employee-identified attendance events even when the minor code is uncommon', () => {
    const result = internals.isValidPunchEvent({
      major: 5,
      minor: 21,
      time: '2026-06-26T12:03:16+03:00',
      employeeNoString: '00000016',
    });

    expect(result).toBe(true);
  });

  it('keeps supported attendance minor codes', () => {
    const result = internals.isValidPunchEvent({
      major: 5,
      minor: 38,
      time: '2026-06-26T11:27:28+03:00',
    });

    expect(result).toBe(true);
  });

  it('builds the preferred dedupe key from device id and serial number', () => {
    const result = internals.buildAttendanceEventKey(
      12,
      '00000001',
      new Date('2026-05-25T08:30:00+03:00'),
      5,
      1,
      'ABC-123',
      2,
    );

    expect(result).toBe('device:12:serial:ABC-123');
  });

  it('falls back to device, employee, time, major, minor, and door for dedupe when serial number is missing', () => {
    const result = internals.buildAttendanceEventKey(
      12,
      '00000001',
      new Date('2026-05-25T08:30:00+03:00'),
      5,
      1,
      null,
      2,
    );

    expect(result).toBe(
      'device:12|employee:00000001|time:2026-05-25T05:30:00.000Z|major:5|minor:1|door:2',
    );
  });

  it('builds queue job ids with the sync job timestamp to avoid collisions after database resets', () => {
    const result = internals.buildAttendanceSyncQueueJobId(
      1,
      1,
      2,
      new Date('2026-06-27T07:03:47.624Z'),
    );

    expect(result).toBe('attendance-sync-1-1-2-1782543827624');
  });

  it('detects mismatched Bull job payloads so stale DB locks can be released', () => {
    const syncJob = {
      id: 2,
      companyId: 1,
      deviceId: 1,
      syncStartTime: '2026-06-27T00:00:00+03:00',
      syncEndTime: '2026-06-27T23:59:59+03:00',
      metadata: {
        maxResults: 100,
        employeeNo: null,
      },
    } as unknown as HikvisionAttendanceSyncJob;

    const queueData: HikvisionSyncJobData = {
      companyId: 1,
      deviceId: 1,
      requestedByUserId: 2,
      requestedByCompanyUserId: null,
      requestedAt: '2026-06-26T12:37:41.501Z',
      attendanceSyncJobId: 2,
      attendanceStartTime: '2026-06-23T00:00:00+03:00',
      attendanceEndTime: '2026-06-24T23:59:59+03:00',
      attendanceMaxResults: 3,
    };

    const result = internals.doesQueueJobMatchAttendanceSyncRecord(
      syncJob,
      queueData,
    );

    expect(result).toBe(false);
  });

  it.each([
    {
      processingStatus: AttendanceProcessingJobStatusEnum.SUCCESS,
      syncStatus: 'SUCCESS',
      advancesCursor: 1,
    },
    {
      processingStatus: AttendanceProcessingJobStatusEnum.FAILED,
      syncStatus: 'PARTIAL',
      advancesCursor: 0,
    },
  ])(
    'paginates and finishes the sync as $syncStatus after processing',
    async ({ processingStatus, syncStatus, advancesCursor }) => {
      const device = {
        id: 44,
        companyId: 7,
        branchId: null,
      } as AttendanceDevice;
      const requestedPositions: number[] = [];

      jest.spyOn(service as any, 'normalizeCondition').mockResolvedValue({
        searchID: 'attendance_sync',
        searchResultPosition: 0,
        maxResults: 100,
        major: 5,
        minor: 0,
        startTime: '2026-05-25T00:00:00+03:00',
        endTime: '2026-05-26T23:59:59+03:00',
      });
      jest
        .spyOn(service as any, 'fetchTotalMatchesHint')
        .mockResolvedValue(null);
      jest
        .spyOn(service as any, 'requestAcsEventsWithRetry')
        .mockImplementation(
          (
            _companyId: number,
            _deviceId: number,
            payload: { AcsEventCond: { searchResultPosition: number } },
          ) => {
            requestedPositions.push(payload.AcsEventCond.searchResultPosition);

            const position = payload.AcsEventCond.searchResultPosition;
            if (position === 0) {
              return {
                ok: true,
                status: 200,
                raw: '{}',
                parsed: {
                  AcsEvent: {
                    searchID: 'attendance_sync',
                    responseStatusStrg: 'MORE',
                    numOfMatches: 100,
                    totalMatches: 232,
                    InfoList: Array.from({ length: 100 }, (_, index) => ({
                      serialNo: `S-${index + 1}`,
                    })),
                  },
                },
              };
            }

            if (position === 100) {
              return {
                ok: true,
                status: 200,
                raw: '{}',
                parsed: {
                  AcsEvent: {
                    searchID: 'attendance_sync',
                    responseStatusStrg: 'MORE',
                    numOfMatches: 100,
                    totalMatches: 232,
                    InfoList: Array.from({ length: 100 }, (_, index) => ({
                      serialNo: `S-${index + 101}`,
                    })),
                  },
                },
              };
            }

            return {
              ok: true,
              status: 200,
              raw: '{}',
              parsed: {
                AcsEvent: {
                  searchID: 'attendance_sync',
                  responseStatusStrg: 'OK',
                  numOfMatches: 32,
                  totalMatches: 232,
                  InfoList: Array.from({ length: 32 }, (_, index) => ({
                    serialNo: `S-${index + 201}`,
                  })),
                },
              },
            };
          },
        );
      jest
        .spyOn(service as any, 'persistAttendanceEvents')
        .mockImplementation(
          (
            _device: AttendanceDevice,
            events: Array<Record<string, unknown>>,
          ) => ({
            received: events.length,
            validPunchRecords: events.length,
            skippedSystemEvents: 0,
            created: events.length,
            skipped: 0,
            failed: 0,
            updated: 0,
            unmappedEmployees: 0,
            rawLogIds: events.map((event) =>
              Number(String(event.serialNo).slice(2)),
            ),
          }),
        );
      jest
        .spyOn(service as any, 'persistSyncLogSafe')
        .mockResolvedValue(undefined);
      const markSynced = jest
        .spyOn(service as any, 'markDeviceAttendanceSynced')
        .mockResolvedValue(undefined);
      let processingStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        processingStarted = resolve;
      });
      let finishProcessing!: () => void;
      const processing = new Promise<void>((resolve) => {
        finishProcessing = resolve;
      });
      attendanceRecalculationService.processDeviceLogs.mockImplementation(
        async () => {
          processingStarted();
          await processing;
          return {
            status: processingStatus,
            error: 'Summary processing failed',
          };
        },
      );

      const syncing = internals.syncByCondition(
        7,
        device,
        {
          searchID: 'attendance_sync',
          searchResultPosition: 0,
          maxResults: 100,
          startTime: '2026-05-25T00:00:00+03:00',
          endTime: '2026-05-26T23:59:59+03:00',
        },
        {
          trigger: 'MANUAL',
          updateSyncCursor: true,
        },
      );
      await started;
      expect(markSynced).not.toHaveBeenCalled();
      expect(
        attendanceRecalculationService.processDeviceLogs,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          rawLogIds: Array.from({ length: 232 }, (_, index) => index + 1),
        }),
      );
      finishProcessing();
      const result = await syncing;
      expect(markSynced).toHaveBeenCalledTimes(advancesCursor);

      expect(requestedPositions).toEqual([0, 100, 200]);
      expect(result.totalMatches).toBe(232);
      expect(result.totalFetched).toBe(232);
      expect(result.inserted).toBe(232);
      expect(result.duplicatesSkipped).toBe(0);
      expect(result.status).toBe(syncStatus);
    },
  );

  it('can pull again when a previous sync stored a cursor in the future', () => {
    const device = {
      timezone: 'Africa/Dar_es_Salaam',
      metadata: {
        hikvision: {
          attendance: { last_sync_at: '2026-06-12T23:59:59+03:00' },
        },
      },
    } as AttendanceDevice;

    expect(
      internals.buildAutomaticSyncRange(
        device,
        new Date('2026-06-12T15:00:00Z'),
      ),
    ).toEqual({
      startTime: '2026-06-12T17:50:00+03:00',
      endTime: '2026-06-12T18:00:00+03:00',
    });
  });

  it('overlaps the last automatic pull so a late device event can still be fetched', () => {
    const device = {
      timezone: 'Africa/Dar_es_Salaam',
      metadata: {
        hikvision: {
          attendance: { last_sync_at: '2026-06-12T17:58:00+03:00' },
        },
      },
    } as AttendanceDevice;
    expect(
      internals.buildAutomaticSyncRange(
        device,
        new Date('2026-06-12T15:00:00Z'),
      ),
    ).toEqual({
      startTime: '2026-06-12T17:48:00+03:00',
      endTime: '2026-06-12T18:00:00+03:00',
    });
  });

  it('retains unmapped attendance events so employee mappings can be repaired later', async () => {
    const device = {
      id: 44,
      companyId: 7,
      branchId: 2,
    } as AttendanceDevice;
    jest.spyOn(service as any, 'mapEventsToRows').mockResolvedValue([
      {
        companyId: 7,
        branchId: 2,
        deviceId: 44,
        employeeId: null,
        isEmployeeMapped: false,
        employeeNo: 'DEV-404',
        employeeName: null,
        cardNo: null,
        eventTime: new Date('2026-07-24T08:00:00.000Z'),
        major: 5,
        minor: 38,
        eventType: 'VALID_FINGERPRINT_OR_CARD_OR_PASSWORD_ACCESS',
        attendanceStatus: null,
        verifyMode: null,
        doorNo: 1,
        cardReaderNo: 1,
        cardReaderKind: '0',
        serialNo: 'SER-404',
        deviceTime: new Date('2026-07-24T08:00:00.000Z'),
        deviceNo: '0',
        remoteHostAddr: '0.0.0.0',
        netUser: null,
        userType: 'normal',
        statusValue: 0,
        eventKey: 'device:44:serial:SER-404',
        processingStatus: 'UNMATCHED_EMPLOYEE',
        rawPayload: {
          employeeNoString: 'DEV-404',
          time: '2026-07-24T11:00:00+03:00',
        },
      },
    ]);
    attendanceLogRepository.find.mockResolvedValue([]);

    const result = await internals.persistAttendanceEvents(device, [
      {
        employeeNoString: 'DEV-404',
        time: '2026-07-24T11:00:00+03:00',
      },
    ]);

    expect(result).toEqual({
      received: 1,
      validPunchRecords: 1,
      skippedSystemEvents: 0,
      created: 1,
      skipped: 0,
      failed: 0,
      updated: 0,
      unmappedEmployees: 1,
      rawLogIds: [99],
    });
    expect(attendanceLogRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: null,
        isEmployeeMapped: false,
        processingStatus: 'UNMATCHED_EMPLOYEE',
        rawPayload: expect.objectContaining({ employeeNoString: 'DEV-404' }),
      }),
    );
  });

  it('returns a retained unmapped event to pending when its employee is resolved', async () => {
    const existing = {
      isEmployeeMapped: false,
      employeeId: null,
      employeeNo: 'DEV-404',
      processingStatus: 'UNMATCHED_EMPLOYEE',
      processedAt: new Date('2026-07-24T09:00:00.000Z'),
      lastProcessingError: 'Employee identity not found',
    };
    const mapped = {
      employeeId: 77,
      isEmployeeMapped: true,
      employeeNo: 'DEV-404',
    };

    const changed = await (service as any).applyAttendanceLogChanges(
      existing,
      mapped,
    );

    expect(changed).toBe(true);
    expect(existing).toEqual(
      expect.objectContaining({
        employeeId: 77,
        isEmployeeMapped: true,
        processingStatus: 'PENDING',
        processedAt: null,
        lastProcessingError: null,
      }),
    );
    expect(attendanceLogRepository.save).toHaveBeenCalledWith(existing);
  });

  it('filters non-attendance major events before persisting logs', async () => {
    const device = { id: 44, companyId: 7, branchId: 2 } as AttendanceDevice;
    const mapEvents = jest.spyOn(service as any, 'mapEventsToRows');

    const result = await internals.persistAttendanceEvents(device, [
      {
        major: 3,
        minor: 1,
        employeeNoString: 'EMP-001',
        time: '2026-07-24T11:00:00+03:00',
      },
    ]);

    expect(result).toEqual({
      received: 1,
      validPunchRecords: 0,
      skippedSystemEvents: 1,
      created: 0,
      skipped: 0,
      failed: 0,
      updated: 0,
      unmappedEmployees: 0,
      rawLogIds: [],
    });
    expect(mapEvents).not.toHaveBeenCalled();
    expect(attendanceLogRepository.save).not.toHaveBeenCalled();
  });

  it('interprets offset-free device event times in the configured device timezone', () => {
    const result = internals.mapEventToRow(
      {
        id: 44,
        companyId: 7,
        branchId: 2,
        timezone: 'Africa/Dar_es_Salaam',
      } as AttendanceDevice,
      {
        major: 5,
        minor: 38,
        employeeNoString: 'EMP-001',
        time: '2026-07-24T11:00:00',
      },
      101,
    );

    expect(result.eventTime).toEqual(new Date('2026-07-24T08:00:00.000Z'));
    expect(result.deviceTime).toEqual(new Date('2026-07-24T08:00:00.000Z'));
  });

  it('retries transient Hikvision HTTP errors but returns non-retryable errors immediately', async () => {
    const searchAcsEvents = jest
      .fn()
      .mockResolvedValueOnce({ status: 503, ok: false, parsed: {} })
      .mockResolvedValueOnce({ status: 200, ok: true, parsed: {} });
    (service as any).hikvisionAccessControlService = { searchAcsEvents };

    const result = await (service as any).requestAcsEventsWithRetry(
      7,
      44,
      { AcsEventCond: {} },
      1,
    );

    expect(result.status).toBe(200);
    expect(searchAcsEvents).toHaveBeenCalledTimes(2);

    searchAcsEvents.mockReset().mockResolvedValue({
      status: 401,
      ok: false,
      parsed: {},
    });
    await (service as any).requestAcsEventsWithRetry(
      7,
      44,
      { AcsEventCond: {} },
      2,
    );
    expect(searchAcsEvents).toHaveBeenCalledTimes(1);
  });

  it('resolves attendance employee numbers through the device assignment resolver before falling back to employee_no', async () => {
    attendanceEmployeeResolver.resolveEmployeeId
      .mockResolvedValueOnce({ employeeId: 41, reason: 'ASSIGNMENT_MAP' })
      .mockResolvedValueOnce({ employeeId: null, reason: 'IDENTITY_NOT_FOUND' })
      .mockResolvedValueOnce({ employeeId: 77, reason: 'EMPLOYEE_NO_MATCH' });

    const result = await internals.resolveEmployeeMappings(7, 44, [
      'DEV-001',
      'DEV-404',
      'EMP-077',
    ]);

    expect(
      attendanceEmployeeResolver.resolveEmployeeId,
    ).toHaveBeenNthCalledWith(1, 7, 'DEV-001', 44);
    expect(
      attendanceEmployeeResolver.resolveEmployeeId,
    ).toHaveBeenNthCalledWith(2, 7, 'DEV-404', 44);
    expect(
      attendanceEmployeeResolver.resolveEmployeeId,
    ).toHaveBeenNthCalledWith(3, 7, 'EMP-077', 44);
    expect([...result.entries()]).toEqual([
      ['DEV-001', 41],
      ['EMP-077', 77],
    ]);
  });
});
