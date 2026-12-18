import { QueryFailedError, Repository } from 'typeorm';
import { HikvisionAttendanceLog } from '../../../hikvision/entities/hikvision-attendance-log.entity';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { AttendanceEmployeeResolverService } from './attendance-employee-resolver.service';
import { AttendanceProcessingExceptionsService } from './attendance-processing-exceptions.service';
import { AttendanceProcessingService } from './attendance-processing.service';
import { AttendanceEventDirectionResolverService } from './attendance-event-direction-resolver.service';
import { AttendanceProcessedEvent } from './entities/attendance-processed-event.entity';
import { AttendanceExceptionTypeEnum } from './enums/attendance-exception-type.enum';
import { AttendanceProcessedEventDirectionEnum } from './enums/attendance-processed-event-direction.enum';
import { AttendanceRawLogProcessingStatusEnum } from './enums/attendance-raw-log-processing-status.enum';
import { AttendanceCheckpoint } from '../checkpoints/entities/attendance-checkpoint.entity';
import { AttendancePolicy } from '../policies/entities/attendance-policy.entity';

type MockRepo = Record<string, jest.Mock>;

const createRepositoryMock = <T>(): MockRepo => ({
  findOne: jest.fn(),
  save: jest.fn((value: T) => Promise.resolve(value)),
  update: jest.fn(() => Promise.resolve({ affected: 1 })),
  create: jest.fn((value: T) => value),
  createQueryBuilder: jest.fn(),
});

const createQueryBuilderMock = (rows: HikvisionAttendanceLog[]) => ({
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  getMany: jest.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce([]),
});

describe('AttendanceProcessingService', () => {
  let service: AttendanceProcessingService;
  let rawLogRepository: MockRepo;
  let processedEventRepository: MockRepo;
  let employeeResolver: { resolveEmployeeId: jest.Mock };
  let exceptionService: { replaceForRawLog: jest.Mock };
  let dailySummaryService: {
    rebuildSummariesForRange: jest.Mock;
    rebuildSummariesForEmployeeDates: jest.Mock;
  };
  let directionResolver: { resolveHikvision: jest.Mock };
  let attendancePolicyRepository: MockRepo;
  let checkpointRepository: MockRepo;

  beforeEach(() => {
    rawLogRepository = createRepositoryMock();
    processedEventRepository = createRepositoryMock();
    employeeResolver = {
      resolveEmployeeId: jest.fn(),
    };
    exceptionService = {
      replaceForRawLog: jest.fn(() => Promise.resolve([])),
    };
    dailySummaryService = {
      rebuildSummariesForEmployeeDates: jest.fn().mockResolvedValue({
        summariesUpserted: 1,
        employeeCount: 1,
        daysComputed: 2,
      }),
      rebuildSummariesForRange: jest.fn(() =>
        Promise.resolve({
          summariesUpserted: 0,
          employeeCount: 0,
          daysComputed: 0,
        }),
      ),
    };
    directionResolver = {
      resolveHikvision: jest
        .fn()
        .mockReturnValue(AttendanceProcessedEventDirectionEnum.IN),
    };
    attendancePolicyRepository = createRepositoryMock();
    attendancePolicyRepository.findOne.mockResolvedValue(null);
    checkpointRepository = createRepositoryMock();
    checkpointRepository.find = jest.fn().mockResolvedValue([]);

    service = new AttendanceProcessingService(
      rawLogRepository as unknown as Repository<HikvisionAttendanceLog>,
      processedEventRepository as unknown as Repository<AttendanceProcessedEvent>,
      employeeResolver as unknown as AttendanceEmployeeResolverService,
      exceptionService as unknown as AttendanceProcessingExceptionsService,
      dailySummaryService as unknown as AttendanceDailySummaryService,
      directionResolver as unknown as AttendanceEventDirectionResolverService,
      attendancePolicyRepository as unknown as Repository<AttendancePolicy>,
      checkpointRepository as unknown as Repository<AttendanceCheckpoint>,
    );
  });

  it.each([false, true])(
    'updates the fetched employee and overnight shift with a concurrent insert set to %s',
    async (concurrentInsert) => {
      const query = createQueryBuilderMock([
        {
          id: 42,
          companyId: 5,
          deviceId: 7,
          employeeNo: '39',
          eventTime: new Date('2026-06-12T00:30:00+03:00'),
          rawPayload: { employeeNoString: '39' },
        } as HikvisionAttendanceLog,
      ]);
      rawLogRepository.createQueryBuilder.mockReturnValue(query);
      employeeResolver.resolveEmployeeId.mockResolvedValue({
        employeeId: 101,
        reason: 'ASSIGNMENT_MAP',
      });
      if (concurrentInsert) {
        processedEventRepository.save.mockRejectedValueOnce(
          new QueryFailedError(
            'INSERT',
            [],
            Object.assign(new Error('Duplicate event'), { code: '23505' }),
          ),
        );
      }

      const result = await service.processRange(
        5,
        { start_date: '2026-06-12', end_date: '2026-06-12', device_id: 7 },
        [42],
      );

      expect(query.andWhere).toHaveBeenCalledWith('log.id = ANY(:rawLogIds)', {
        rawLogIds: [42],
      });
      expect(
        dailySummaryService.rebuildSummariesForEmployeeDates,
      ).toHaveBeenCalledWith({
        companyId: 5,
        employeeDates: [
          { employeeId: 101, attendanceDate: '2026-06-12' },
          { employeeId: 101, attendanceDate: '2026-06-11' },
        ],
      });
      expect(
        dailySummaryService.rebuildSummariesForRange,
      ).not.toHaveBeenCalled();
      expect(rawLogRepository.update).toHaveBeenCalledTimes(
        concurrentInsert ? 0 : 1,
      );
      expect(result.summariesUpserted).toBe(1);
    },
  );

  it('does not rewrite an existing historical event after an explicit unlink', async () => {
    const rawLog = {
      id: 42,
      companyId: 5,
      branchId: 2,
      deviceId: 7,
      employeeNo: '39',
      eventTime: new Date('2026-06-12T08:00:00Z'),
      processingAttempts: 1,
    } as unknown as HikvisionAttendanceLog;
    rawLogRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilderMock([rawLog]),
    );
    processedEventRepository.findOne.mockResolvedValue({
      employeeId: 101,
      attendanceDate: '2026-06-12',
    });
    employeeResolver.resolveEmployeeId.mockResolvedValue({
      employeeId: null,
      reason: 'EXPLICITLY_UNLINKED',
    });
    await service.processRange(5, {
      start_date: '2026-06-12',
      end_date: '2026-06-12',
      rebuild_summaries: false,
    });
    expect(processedEventRepository.save).not.toHaveBeenCalled();
    expect(rawLogRepository.update).not.toHaveBeenCalled();
    expect(exceptionService.replaceForRawLog).not.toHaveBeenCalled();
  });

  it('marks empty employee number raw logs as exceptions instead of dropping them', async () => {
    const rawLog = {
      id: 10,
      companyId: 5,
      branchId: 2,
      deviceId: 7,
      employeeNo: '',
      eventTime: new Date('2026-06-12T08:00:00Z'),
      eventType: 'ACCESS_CONTROL_EVENT',
      verifyMode: 'CARD',
      rawPayload: { employeeNoString: '' },
      processingAttempts: 0,
    } as unknown as HikvisionAttendanceLog;

    rawLogRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilderMock([rawLog]),
    );
    processedEventRepository.findOne.mockResolvedValue(null);

    await service.processRange(5, {
      start_date: '2026-06-12',
      end_date: '2026-06-12',
      rebuild_summaries: false,
    });

    expect(employeeResolver.resolveEmployeeId).not.toHaveBeenCalled();
    expect(exceptionService.replaceForRawLog).toHaveBeenCalledWith(
      10,
      expect.arrayContaining([
        expect.objectContaining({
          exceptionType: AttendanceExceptionTypeEnum.EMPTY_EMPLOYEE_NO,
        }),
      ]),
    );
    expect(rawLogRepository.update).toHaveBeenCalledWith(
      10,
      expect.objectContaining({
        processingStatus: AttendanceRawLogProcessingStatusEnum.EXCEPTION,
      }),
    );
  });

  it('marks matched raw logs as processed', async () => {
    const rawLog = {
      id: 11,
      companyId: 5,
      branchId: 2,
      deviceId: 7,
      employeeNo: 'HIK-1001',
      eventTime: new Date('2026-06-12T08:00:00Z'),
      eventType: 'ACCESS_CONTROL_EVENT',
      verifyMode: 'FINGERPRINT',
      rawPayload: { employeeNoString: 'HIK-1001' },
      processingAttempts: 0,
    } as unknown as HikvisionAttendanceLog;

    rawLogRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilderMock([rawLog]),
    );
    processedEventRepository.findOne.mockResolvedValue(null);
    employeeResolver.resolveEmployeeId.mockResolvedValue({
      employeeId: 101,
      reason: 'ASSIGNMENT_MAP',
    });

    await service.processRange(5, {
      start_date: '2026-06-12',
      end_date: '2026-06-12',
      rebuild_summaries: false,
    });

    expect(employeeResolver.resolveEmployeeId).toHaveBeenCalledWith(
      5,
      'HIK-1001',
      7,
    );
    expect(exceptionService.replaceForRawLog).toHaveBeenCalledWith(11, []);
    expect(rawLogRepository.update).toHaveBeenCalledWith(
      11,
      expect.objectContaining({
        processingStatus: AttendanceRawLogProcessingStatusEnum.PROCESSED,
      }),
    );
  });

  it('accepts device logs from an active required device checkpoint', async () => {
    const rawLog = {
      id: 12,
      companyId: 5,
      branchId: 2,
      deviceId: 7,
      employeeNo: 'HIK-1001',
      eventTime: new Date('2026-06-12T08:00:00Z'),
      eventType: 'ACCESS_CONTROL_EVENT',
      verifyMode: 'FINGERPRINT',
      rawPayload: { employeeNoString: 'HIK-1001' },
      processingAttempts: 0,
    } as unknown as HikvisionAttendanceLog;
    rawLogRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilderMock([rawLog]),
    );
    processedEventRepository.findOne.mockResolvedValue(null);
    employeeResolver.resolveEmployeeId.mockResolvedValue({
      employeeId: 101,
      reason: 'ASSIGNMENT_MAP',
    });
    attendancePolicyRepository.findOne.mockResolvedValue({ id: 33 });
    checkpointRepository.find.mockResolvedValue([
      { id: 2, name: 'Front gate', deviceId: 7 },
    ]);

    await service.processRange(5, {
      start_date: '2026-06-12',
      end_date: '2026-06-12',
      rebuild_summaries: false,
    });

    expect(processedEventRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ isValid: true, processingStatus: 'PROCESSED' }),
    );
    expect(exceptionService.replaceForRawLog).toHaveBeenCalledWith(12, []);
  });

  it('records an exception when a raw log misses all required device checkpoints', async () => {
    const rawLog = {
      id: 13,
      companyId: 5,
      branchId: 2,
      deviceId: 9,
      employeeNo: 'HIK-1001',
      eventTime: new Date('2026-06-12T08:00:00Z'),
      eventType: 'ACCESS_CONTROL_EVENT',
      verifyMode: 'FINGERPRINT',
      rawPayload: { employeeNoString: 'HIK-1001' },
      processingAttempts: 0,
    } as unknown as HikvisionAttendanceLog;
    rawLogRepository.createQueryBuilder.mockReturnValue(
      createQueryBuilderMock([rawLog]),
    );
    processedEventRepository.findOne.mockResolvedValue(null);
    employeeResolver.resolveEmployeeId.mockResolvedValue({
      employeeId: 101,
      reason: 'ASSIGNMENT_MAP',
    });
    attendancePolicyRepository.findOne.mockResolvedValue({ id: 33 });
    checkpointRepository.find.mockResolvedValue([
      { id: 2, name: 'Front gate', deviceId: 7 },
    ]);

    await service.processRange(5, {
      start_date: '2026-06-12',
      end_date: '2026-06-12',
      rebuild_summaries: false,
    });

    expect(processedEventRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        isValid: false,
        processingStatus: 'DEVICE_CHECKPOINT_NOT_SATISFIED',
      }),
    );
    expect(exceptionService.replaceForRawLog).toHaveBeenCalledWith(
      13,
      expect.arrayContaining([
        expect.objectContaining({
          exceptionType:
            AttendanceExceptionTypeEnum.DEVICE_CHECKPOINT_NOT_SATISFIED,
        }),
      ]),
    );
  });
});
