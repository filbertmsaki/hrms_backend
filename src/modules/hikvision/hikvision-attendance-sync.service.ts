import {
  BadRequestException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { In, IsNull, Repository } from 'typeorm';
import {
  isDuplicateDbError,
  sleep,
  toDisplayString,
  toNullableDate,
  toNullableNumber,
  toNullableString,
  toObject,
} from './helpers/hikvision-utils';
import { HikvisionHelperService } from './helpers/hikvision-helper.service';
import { HikvisionJobAccessService } from './hikvision-job-access.service';
import { PostgresAdvisoryLockService } from '../../common/database/postgres-advisory-lock.service';
import { SortDirection } from '../../common/dto/pagination.dto';
import { AttendanceDevice } from '../access-control/attendance-devices/entities/attendance-device.entity';
import { buildAttendanceDeviceSearchId } from '../access-control/attendance-devices/utils/attendance-device-search-id.util';
import { HikvisionSyncLog } from '../access-control/hikvision-sync-logs/entity/hikvision-sync-log.entity';
import { HikvisionSyncLogDirectionEnum } from '../access-control/hikvision-sync-logs/enum/hikvision-sync-log-direction.enum';
import { HikvisionSyncLogStatusEnum } from '../access-control/hikvision-sync-logs/enum/hikvision-sync-log-status.enum';
import { HikvisionSyncLogTypeEnum } from '../access-control/hikvision-sync-logs/enum/hikvision-sync-log-type.enum';
import { addDaysToDateOnly, buildPaginationMeta } from '../hr/shared/hr.utils';
import { createAttendanceHash } from '../hr/attendance/shared/attendance-hash.util';
import { AttendanceEmployeeResolverService } from '../hr/attendance/processing/attendance-employee-resolver.service';
import { AttendanceRecalculationService } from '../hr/attendance/processing/attendance-recalculation.service';
import { AttendanceProcessingJobStatusEnum } from '../hr/attendance/processing/enums/attendance-processing-job-status.enum';
import { AttendanceRawLogProcessingStatusEnum } from '../hr/attendance/processing/enums/attendance-raw-log-processing-status.enum';
import { Employee } from '../hr/employees/entities/employee.entity';
import { AcsEventCondDto } from './dto/acs-event-cond.dto';
import { QueryHikvisionAttendanceLogsDto } from './dto/query-hikvision-attendance-logs.dto';
import { QueryHikvisionAttendanceSyncHistoryDto } from './dto/query-hikvision-attendance-sync-history.dto';
import { HikvisionAttendanceLog } from './entities/hikvision-attendance-log.entity';
import { HikvisionAttendanceSyncJob } from './entities/hikvision-attendance-sync-job.entity';
import { HikvisionAttendanceSyncJobStatusEnum } from './enums/hikvision-attendance-sync-job-status.enum';
import { HikvisionAccessControlService } from './hikvision-access-control.service';
import {
  HIKVISION_SYNC_QUEUE,
  HikvisionSyncJobData,
  HikvisionSyncJobName,
} from './hikvision-sync-job.constants';

type AttendanceSyncStatus = 'SUCCESS' | 'PARTIAL' | 'FAILED';
type AttendanceSyncTrigger = 'MANUAL' | 'SCHEDULED';
type AutomaticAttendanceSyncStatus = AttendanceSyncStatus | 'SKIPPED';

type SyncAccumulator = {
  totalMatches: number;
  pagesProcessed: number;
  recordsReceived: number;
  validPunchRecords: number;
  skippedSystemEvents: number;
  recordsCreated: number;
  recordsSkipped: number;
  recordsFailed: number;
  recordsUpdated: number;
  unmappedEmployees: number;
};

function attendanceSyncCounters(): SyncAccumulator {
  return {
    totalMatches: 0,
    pagesProcessed: 0,
    recordsReceived: 0,
    validPunchRecords: 0,
    skippedSystemEvents: 0,
    recordsCreated: 0,
    recordsSkipped: 0,
    recordsFailed: 0,
    recordsUpdated: 0,
    unmappedEmployees: 0,
  };
}

type ParsedAcsEventPage = {
  searchID: string;
  responseStatusStrg: string;
  numOfMatches: number;
  totalMatches: number;
  infoList: Record<string, unknown>[];
  raw: Record<string, unknown>;
};

type PersistResult = {
  received: number;
  validPunchRecords: number;
  skippedSystemEvents: number;
  created: number;
  skipped: number;
  failed: number;
  updated: number;
  unmappedEmployees: number;
  rawLogIds: number[];
};

type MappedAttendanceRow = {
  companyId: number;
  branchId: number | null;
  deviceId: number;
  employeeId: number | null;
  isEmployeeMapped: boolean;
  employeeNo: string;
  employeeName: string | null;
  cardNo: string | null;
  eventTime: Date;
  major: number;
  minor: number;
  eventType: string | null;
  attendanceStatus: string | null;
  verifyMode: string | null;
  doorNo: number | null;
  cardReaderNo: number | null;
  cardReaderKind: string | null;
  serialNo: string | null;
  deviceTime: Date | null;
  deviceNo: string | null;
  remoteHostAddr: string | null;
  netUser: string | null;
  userType: string | null;
  statusValue: number | null;
  eventKey: string;
  processingStatus: AttendanceRawLogProcessingStatusEnum;
  payloadHash: string;
  receivedAt: Date;
  sourceTimezone: string | null;
  rawPayload: Record<string, unknown>;
};

type SyncByConditionOptions = {
  trigger: AttendanceSyncTrigger;
  updateSyncCursor: boolean;
  requestedByCompanyUserId?: number | null;
  queueAttendanceRecalculation?: boolean;
};

type AttendanceSyncExecutionOptions = {
  queueAttendanceRecalculation?: boolean;
};

type AttendanceSyncByConditionResult = {
  success: boolean;
  deviceId: number;
  startTime: string | null;
  endTime: string | null;
  totalMatches: number;
  pagesProcessed: number;
  recordsReceived: number;
  totalFetched: number;
  validPunchRecords: number;
  skippedSystemEvents: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsSkipped: number;
  recordsFailed: number;
  duplicatesSkipped: number;
  unmappedEmployees: number;
  inserted: number;
  status: AttendanceSyncStatus;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string;
};

type AutomaticAttendanceSyncWindowOptions = {
  now?: Date;
  startTime?: string;
  endTime?: string;
};

@Injectable()
export class HikvisionAttendanceSyncService {
  private readonly logger = new Logger(HikvisionAttendanceSyncService.name);
  private readonly attendanceEventAttribute = 'attendance';
  private readonly attendanceMajorCode = 5;
  private readonly supportedAttendanceMinorCodes = new Set([
    1, 2, 3, 4, 38, 75, 76,
  ]);
  private readonly defaultAttendancePageSize = 100;
  private readonly absoluteAttendancePageSize = 1000;
  private readonly automaticSyncLookbackMinutes = 10;
  private readonly attendanceJobRetentionSeconds = 24 * 60 * 60;
  private readonly maxAttendancePaginationPages = 10000;
  private readonly attendanceSearchWindowMs = 28 * 24 * 60 * 60 * 1000;

  constructor(
    @InjectRepository(AttendanceDevice)
    private readonly deviceRepository: Repository<AttendanceDevice>,
    @InjectRepository(HikvisionAttendanceLog)
    private readonly attendanceLogRepository: Repository<HikvisionAttendanceLog>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(HikvisionAttendanceSyncJob)
    private readonly attendanceSyncJobRepository: Repository<HikvisionAttendanceSyncJob>,
    @InjectRepository(HikvisionSyncLog)
    private readonly hikvisionSyncLogRepository: Repository<HikvisionSyncLog>,
    @InjectQueue(HIKVISION_SYNC_QUEUE)
    private readonly hikvisionSyncQueue: Queue<HikvisionSyncJobData>,
    private readonly hikvisionAccessControlService: HikvisionAccessControlService,
    private readonly hikvisionHelper: HikvisionHelperService,
    private readonly attendanceEmployeeResolver: AttendanceEmployeeResolverService,
    @Inject(forwardRef(() => AttendanceRecalculationService))
    private readonly attendanceRecalculationService: AttendanceRecalculationService,
    private readonly config: ConfigService,
    private readonly jobAccess: HikvisionJobAccessService,
    private readonly jobLocks: PostgresAdvisoryLockService,
  ) {}

  async getAcsEventCapabilities(companyId: number, deviceId: number) {
    await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );

    const response =
      await this.hikvisionAccessControlService.getAcsEventCapabilities(
        companyId,
        deviceId,
      );
    if (!response.ok) {
      throw new BadRequestException(
        `AcsEvent capabilities request failed with HTTP ${response.status}`,
      );
    }

    const parsed = toObject(response.parsed);
    return {
      deviceId,
      capabilities: parsed,
      maxResultsCapability: this.resolveMaxResultsCapability(parsed) ?? null,
      enforcedMaxResults: this.defaultAttendancePageSize,
      eventAttribute: this.attendanceEventAttribute,
    };
  }

  async syncAttendanceByDate(
    companyId: number,
    deviceId: number,
    date: string,
    timezone?: string,
    employeeNo?: string,
    maxResults = this.defaultAttendancePageSize,
    options: AttendanceSyncExecutionOptions = {},
  ) {
    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const selectedTimezone = timezone?.trim() || device.timezone || 'UTC';
    this.ensureValidTimeZone(selectedTimezone);

    const { startTime, endTime } = this.buildDayRange(date, selectedTimezone);
    return this.syncAttendance(
      companyId,
      deviceId,
      startTime,
      endTime,
      employeeNo,
      maxResults,
      null,
      options,
    );
  }

  async syncAttendanceByDateRangeForDeviceTimezone(
    companyId: number,
    deviceId: number,
    startDate: string,
    endDate: string,
    employeeNo?: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByCompanyUserId: number | null = null,
    options: AttendanceSyncExecutionOptions = {},
  ) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      throw new BadRequestException('startDate must be in YYYY-MM-DD format');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      throw new BadRequestException('endDate must be in YYYY-MM-DD format');
    }
    if (endDate < startDate) {
      throw new BadRequestException('endDate cannot be before startDate');
    }

    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const selectedTimezone = device.timezone?.trim() || 'UTC';
    this.ensureValidTimeZone(selectedTimezone);

    const startOffset = this.resolveOffsetForDate(selectedTimezone, startDate);
    const endOffset = this.resolveOffsetForDate(selectedTimezone, endDate);

    return this.syncAttendance(
      companyId,
      deviceId,
      `${startDate}T00:00:00${startOffset}`,
      `${endDate}T23:59:59${endOffset}`,
      employeeNo,
      maxResults,
      requestedByCompanyUserId,
      options,
    );
  }

  async queueAttendanceSyncByDate(
    companyId: number,
    deviceId: number,
    date: string,
    timezone?: string,
    employeeNo?: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByUserId: number | null = null,
    requestedByCompanyUserId: number | null = null,
  ) {
    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const selectedTimezone = timezone?.trim() || device.timezone || 'UTC';
    this.ensureValidTimeZone(selectedTimezone);

    const { startTime, endTime } = this.buildDayRange(date, selectedTimezone);
    return this.queueAttendanceSync(
      companyId,
      deviceId,
      startTime,
      endTime,
      employeeNo,
      maxResults,
      requestedByUserId,
      requestedByCompanyUserId,
    );
  }

  async syncAttendance(
    companyId: number,
    deviceId: number,
    startTime: string,
    endTime: string,
    employeeNo?: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByCompanyUserId: number | null = null,
    options: AttendanceSyncExecutionOptions = {},
  ) {
    if (employeeNo?.trim()) {
      return this.syncAttendanceByEmployee(
        companyId,
        deviceId,
        employeeNo,
        startTime,
        endTime,
        maxResults,
        requestedByCompanyUserId,
        options,
      );
    }

    return this.syncAttendanceByRange(
      companyId,
      deviceId,
      startTime,
      endTime,
      maxResults,
      requestedByCompanyUserId,
      options,
    );
  }

  async syncAttendanceByRange(
    companyId: number,
    deviceId: number,
    startTime: string,
    endTime: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByCompanyUserId: number | null = null,
    options: AttendanceSyncExecutionOptions = {},
  ) {
    this.ensureIsoRange(startTime, endTime);

    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const effectiveMaxResults = await this.resolveEffectiveMaxResults(
      companyId,
      deviceId,
      this.ensurePositiveInteger(maxResults, 'maxResults'),
    );

    return this.syncByCondition(
      companyId,
      device,
      {
        searchID: 'attendance_sync',
        searchResultPosition: 0,
        maxResults: effectiveMaxResults,
        major: this.attendanceMajorCode,
        minor: 0,
        startTime,
        endTime,
      },
      {
        trigger: 'MANUAL',
        updateSyncCursor: false,
        requestedByCompanyUserId,
        queueAttendanceRecalculation:
          options.queueAttendanceRecalculation ?? true,
      },
    );
  }

  async queueAttendanceSync(
    companyId: number,
    deviceId: number,
    startTime: string,
    endTime: string,
    employeeNo?: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByUserId: number | null = null,
    requestedByCompanyUserId: number | null = null,
  ) {
    return this.queueAttendanceSyncByRange(
      companyId,
      deviceId,
      startTime,
      endTime,
      maxResults,
      requestedByUserId,
      requestedByCompanyUserId,
      employeeNo,
    );
  }

  async queueAttendanceSyncByRange(
    companyId: number,
    deviceId: number,
    startTime: string,
    endTime: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByUserId: number | null = null,
    requestedByCompanyUserId: number | null = null,
    employeeNo?: string,
  ) {
    this.ensureIsoRange(startTime, endTime);
    await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );

    const normalizedMaxResults = this.ensurePositiveInteger(
      maxResults,
      'maxResults',
    );
    const normalizedEmployeeNo = employeeNo?.trim()
      ? this.ensureEmployeeNo(employeeNo)
      : null;
    const activeJobKey = this.buildAttendanceSyncJobKey(companyId, deviceId);
    const local = !this.config.get<boolean>('USE_REDIS', false);
    const metadata = {
      maxResults: normalizedMaxResults,
      employeeNo: normalizedEmployeeNo,
      ...(local && { transport: 'local' }),
    };

    const existingActiveJob = await this.findActiveAttendanceSyncJob(
      companyId,
      deviceId,
    );
    if (existingActiveJob) {
      return {
        message: 'Attendance sync is already in progress for this device',
        sync_started: false,
        job: this.mapAttendanceSyncJob(existingActiveJob),
      };
    }

    let syncJob: HikvisionAttendanceSyncJob;
    try {
      syncJob = await this.attendanceSyncJobRepository.save(
        this.attendanceSyncJobRepository.create({
          companyId,
          deviceId,
          activeJobKey,
          status: HikvisionAttendanceSyncJobStatusEnum.PENDING,
          syncStartTime: startTime,
          syncEndTime: endTime,
          requestedByUserId,
          requestedByCompanyUserId,
          totalRecordsPulled: 0,
          totalRecordsSaved: 0,
          metadata,
        }),
      );
    } catch (error) {
      if (isDuplicateDbError(error)) {
        const duplicateJob = await this.findActiveAttendanceSyncJob(
          companyId,
          deviceId,
        );
        if (duplicateJob) {
          return {
            message: 'Attendance sync is already in progress for this device',
            sync_started: false,
            job: this.mapAttendanceSyncJob(duplicateJob),
          };
        }

        syncJob = await this.attendanceSyncJobRepository.save(
          this.attendanceSyncJobRepository.create({
            companyId,
            deviceId,
            activeJobKey,
            status: HikvisionAttendanceSyncJobStatusEnum.PENDING,
            syncStartTime: startTime,
            syncEndTime: endTime,
            requestedByUserId,
            requestedByCompanyUserId,
            totalRecordsPulled: 0,
            totalRecordsSaved: 0,
            metadata,
          }),
        );
      } else {
        throw error;
      }
    }

    if (local) {
      return {
        message: 'Attendance sync started successfully',
        sync_started: true,
        job: this.mapAttendanceSyncJob(syncJob),
      };
    }

    try {
      const queueJobId = this.buildAttendanceSyncQueueJobId(
        companyId,
        deviceId,
        syncJob.id,
        syncJob.createdAt,
      );
      await this.hikvisionSyncQueue.add(
        HikvisionSyncJobName.SYNC_ATTENDANCE,
        {
          companyId,
          deviceId,
          requestedByUserId,
          requestedByCompanyUserId,
          requestedAt: new Date().toISOString(),
          attendanceSyncJobId: syncJob.id,
          attendanceStartTime: startTime,
          attendanceEndTime: endTime,
          attendanceMaxResults: normalizedMaxResults,
          attendanceEmployeeNo: normalizedEmployeeNo ?? undefined,
        },
        {
          jobId: queueJobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: {
            age: this.attendanceJobRetentionSeconds,
            count: 1000,
          },
          removeOnFail: {
            age: 7 * this.attendanceJobRetentionSeconds,
            count: 1000,
          },
        },
      );

      await this.attendanceSyncJobRepository.update(syncJob.id, { queueJobId });
      syncJob.queueJobId = queueJobId;
    } catch (error) {
      await this.attendanceSyncJobRepository.save({
        id: syncJob.id,
        activeJobKey: null,
        status: HikvisionAttendanceSyncJobStatusEnum.FAILED,
        queueJobId: null,
        completedAt: new Date(),
        errorMessage: (error as Error).message,
      });
      throw error;
    }

    return {
      message: 'Attendance sync started successfully',
      sync_started: true,
      job: this.mapAttendanceSyncJob(syncJob),
    };
  }

  async syncAttendanceByEmployee(
    companyId: number,
    deviceId: number,
    employeeNo: string,
    startTime: string,
    endTime: string,
    maxResults = this.defaultAttendancePageSize,
    requestedByCompanyUserId: number | null = null,
    options: AttendanceSyncExecutionOptions = {},
  ) {
    this.ensureIsoRange(startTime, endTime);
    const normalizedEmployeeNo = this.ensureEmployeeNo(employeeNo);

    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const effectiveMaxResults = await this.resolveEffectiveMaxResults(
      companyId,
      deviceId,
      this.ensurePositiveInteger(maxResults, 'maxResults'),
    );

    return this.syncByCondition(
      companyId,
      device,
      {
        searchID: buildAttendanceDeviceSearchId(
          'attendance_sync_employee',
          deviceId,
          normalizedEmployeeNo,
        ),
        searchResultPosition: 0,
        maxResults: effectiveMaxResults,
        major: this.attendanceMajorCode,
        minor: 0,
        employeeNoString: normalizedEmployeeNo,
        startTime,
        endTime,
      },
      {
        trigger: 'MANUAL',
        updateSyncCursor: false,
        requestedByCompanyUserId,
        queueAttendanceRecalculation:
          options.queueAttendanceRecalculation ?? true,
      },
    );
  }

  async syncLatestAttendanceWindow(
    companyId: number,
    deviceId: number,
    options: AutomaticAttendanceSyncWindowOptions = {},
  ): Promise<
    | {
        deviceId: number;
        status: AutomaticAttendanceSyncStatus;
        reason: string;
      }
    | {
        deviceId: number;
        startTime: string | null;
        endTime: string | null;
        totalMatches: number;
        pagesProcessed: number;
        recordsReceived: number;
        recordsCreated: number;
        recordsUpdated: number;
        recordsSkipped: number;
        recordsFailed: number;
        status: AttendanceSyncStatus;
      }
  > {
    const { now = new Date(), startTime, endTime } = options;
    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const syncRange = this.buildAutomaticSyncRange(device, now, {
      startTime,
      endTime,
    });

    if (!syncRange) {
      return {
        deviceId: device.id,
        status: 'SKIPPED',
        reason: 'No new attendance window is available to sync',
      };
    }

    return this.syncByCondition(
      companyId,
      device,
      {
        searchID: 'attendance_sync',
        searchResultPosition: 0,
        maxResults: this.defaultAttendancePageSize,
        major: this.attendanceMajorCode,
        minor: 0,
        startTime: syncRange.startTime,
        endTime: syncRange.endTime,
      },
      {
        trigger: 'SCHEDULED',
        updateSyncCursor: true,
      },
    );
  }

  async pullAttendancePage(
    companyId: number,
    deviceId: number,
    payload: AcsEventCondDto,
  ) {
    const device = await this.hikvisionHelper.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    const normalized = await this.normalizeCondition(
      companyId,
      deviceId,
      payload,
    );

    const response = await this.requestAcsEventsWithRetry(companyId, deviceId, {
      AcsEventCond: normalized,
    });
    if (!response.ok) {
      throw new BadRequestException(
        `AcsEvent request failed with HTTP ${response.status}`,
      );
    }

    const parsedPage = this.parseAcsEventPage(response.parsed);
    const persisted = await this.persistAttendanceEvents(
      device,
      parsedPage.infoList,
    );

    return {
      success: persisted.failed === 0,
      deviceId,
      searchID: parsedPage.searchID,
      searchResultPosition: normalized.searchResultPosition ?? 0,
      maxResults: normalized.maxResults ?? this.defaultAttendancePageSize,
      totalMatches: parsedPage.totalMatches,
      pagesProcessed: 1,
      responseStatusStrg: parsedPage.responseStatusStrg,
      numOfMatches: parsedPage.numOfMatches,
      recordsReceived: persisted.received,
      totalFetched: persisted.received,
      validPunchRecords: persisted.validPunchRecords,
      skippedSystemEvents: persisted.skippedSystemEvents,
      recordsCreated: persisted.created,
      recordsUpdated: persisted.updated,
      recordsSkipped: persisted.skipped,
      recordsFailed: persisted.failed,
      duplicatesSkipped: persisted.skipped,
      unmappedEmployees: persisted.unmappedEmployees,
      inserted: persisted.created,
      status: persisted.failed > 0 ? 'PARTIAL' : 'SUCCESS',
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };
  }

  async findLogs(companyId: number, query: QueryHikvisionAttendanceLogsDto) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'event_time',
      sortOrder = SortDirection.DESC,
      device_id,
      employee_no,
      major,
      minor,
      door_no,
      serial_no,
      start_time,
      end_time,
    } = query;

    if (device_id) {
      await this.hikvisionHelper.findHikvisionDeviceOrFail(
        companyId,
        device_id,
      );
    }

    const qb = this.attendanceLogRepository
      .createQueryBuilder('log')
      .where('log.company_id = :companyId', { companyId });

    if (device_id)
      qb.andWhere('log.device_id = :deviceId', { deviceId: device_id });
    if (employee_no?.trim()) {
      qb.andWhere('log.employee_no = :employeeNo', {
        employeeNo: employee_no.trim(),
      });
    }
    if (major !== undefined) qb.andWhere('log.major = :major', { major });
    if (minor !== undefined) qb.andWhere('log.minor = :minor', { minor });
    if (door_no !== undefined)
      qb.andWhere('log.door_no = :doorNo', { doorNo: door_no });
    if (serial_no?.trim())
      qb.andWhere('log.serial_no = :serialNo', { serialNo: serial_no.trim() });
    if (start_time)
      qb.andWhere('log.event_time >= :startTime', {
        startTime: new Date(start_time),
      });
    if (end_time)
      qb.andWhere('log.event_time <= :endTime', {
        endTime: new Date(end_time),
      });

    const sortableColumns = new Set([
      'created_at',
      'event_time',
      'employee_no',
      'major',
      'minor',
    ]);
    const safeSortBy = sortableColumns.has(sortBy) ? sortBy : 'event_time';
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    const [rows, total] = await qb
      .orderBy(`log.${safeSortBy}`, direction)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: rows.map((row) => this.mapAttendanceLog(row)),
      meta: buildPaginationMeta(total, rows.length, limit, page),
    };
  }

  async findSyncHistory(
    companyId: number,
    deviceId: number,
    query: QueryHikvisionAttendanceSyncHistoryDto,
  ) {
    await this.hikvisionHelper.findHikvisionDeviceOrFail(companyId, deviceId);

    const {
      page = 1,
      limit = 20,
      sortBy = 'started_at',
      sortOrder = SortDirection.DESC,
      status,
      from_date,
      to_date,
    } = query;

    const qb = this.hikvisionSyncLogRepository
      .createQueryBuilder('syncLog')
      .where('syncLog.company_id = :companyId', { companyId })
      .andWhere('syncLog.device_id = :deviceId', { deviceId })
      .andWhere('syncLog.sync_type = :syncType', {
        syncType: HikvisionSyncLogTypeEnum.ATTENDANCE,
      })
      .andWhere('syncLog.direction = :direction', {
        direction: HikvisionSyncLogDirectionEnum.PULL,
      });

    if (status) {
      qb.andWhere('syncLog.status = :status', { status });
    }

    if (from_date) {
      qb.andWhere('syncLog.started_at >= :fromDate', {
        fromDate: new Date(from_date),
      });
    }

    if (to_date) {
      qb.andWhere('syncLog.started_at <= :toDate', {
        toDate: new Date(to_date),
      });
    }

    const allowedSortFields = new Set([
      'started_at',
      'completed_at',
      'created_at',
      'status',
    ]);
    const safeSortBy = allowedSortFields.has(sortBy) ? sortBy : 'started_at';
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    const [items, total] = await qb
      .orderBy(`syncLog.${safeSortBy}`, direction)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      device_id: deviceId,
      data: items.map((item) => this.mapSyncHistory(item)),
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  async getLatestAttendanceSyncStatus(companyId: number, deviceId: number) {
    await this.hikvisionHelper.findHikvisionDeviceOrFail(companyId, deviceId);

    const latestJob = await this.attendanceSyncJobRepository.findOne({
      where: { companyId, deviceId },
      order: { createdAt: 'DESC' },
    });

    if (!latestJob) return { status: null };

    const job = await this.reconcileAttendanceSyncJobState(latestJob);
    return this.mapAttendanceSyncJob(job);
  }

  async runQueuedAttendanceSync(
    jobData: HikvisionSyncJobData,
    attemptInfo: { attemptsMade: number; attempts: number } = {
      attemptsMade: 0,
      attempts: 1,
    },
  ) {
    if (!jobData.attendanceSyncJobId) {
      throw new BadRequestException(
        'Attendance sync job payload is missing attendanceSyncJobId',
      );
    }
    const { result } = await this.jobLocks.runWithLock(
      `hikvision-attendance:${jobData.companyId}:${jobData.attendanceSyncJobId}`,
      () =>
        this.executeAttendanceJob(
          jobData.companyId,
          jobData.deviceId,
          jobData.attendanceSyncJobId!,
          attemptInfo,
        ),
    );
    return result;
  }

  @Interval(10_000)
  async dispatchLocalAttendanceJobs() {
    await this.jobLocks.runWithLock(
      'hikvision-attendance:local-dispatch',
      async () => {
        const jobs = await this.attendanceSyncJobRepository
          .createQueryBuilder('job')
          .where("job.metadata->>'transport' = 'local'")
          .andWhere('job.status IN (:...statuses)', {
            statuses: [
              HikvisionAttendanceSyncJobStatusEnum.PENDING,
              HikvisionAttendanceSyncJobStatusEnum.RUNNING,
            ],
          })
          .orderBy('job.id', 'ASC')
          .take(10)
          .getMany();
        for (const job of jobs) {
          try {
            await this.runQueuedAttendanceSync({
              companyId: job.companyId,
              deviceId: job.deviceId,
              attendanceSyncJobId: job.id,
              requestedByUserId: job.requestedByUserId,
              requestedByCompanyUserId: job.requestedByCompanyUserId,
              requestedAt: job.createdAt.toISOString(),
            });
          } catch (error) {
            this.logger.warn(
              `Local attendance sync ${job.id} for company ${job.companyId} failed`,
              error instanceof Error ? error.message : undefined,
            );
          }
        }
      },
    );
  }

  private async executeAttendanceJob(
    companyId: number,
    deviceId: number,
    jobId: number,
    attemptInfo: { attemptsMade: number; attempts: number },
  ) {
    const syncJob = await this.attendanceSyncJobRepository.findOne({
      where: { id: jobId, companyId, deviceId },
    });

    if (!syncJob) {
      throw new NotFoundException('Attendance sync job record not found');
    }
    if (
      [
        HikvisionAttendanceSyncJobStatusEnum.COMPLETED,
        HikvisionAttendanceSyncJobStatusEnum.FAILED,
      ].includes(syncJob.status)
    )
      return;

    if (!syncJob.syncStartTime || !syncJob.syncEndTime) {
      await this.failAttendanceSyncJob(
        syncJob.id,
        'Attendance sync range is missing',
      );
      throw new BadRequestException('Attendance sync range is missing');
    }

    await this.attendanceSyncJobRepository.save({
      id: syncJob.id,
      status: HikvisionAttendanceSyncJobStatusEnum.RUNNING,
      startedAt: new Date(),
      errorMessage: null,
    });

    try {
      await this.jobAccess.requireRequester(syncJob);
      const metadata = toObject(syncJob.metadata);
      const result = await this.syncAttendance(
        companyId,
        deviceId,
        syncJob.syncStartTime,
        syncJob.syncEndTime,
        toNullableString(metadata.employeeNo) ?? undefined,
        toNullableNumber(metadata.maxResults) ?? this.defaultAttendancePageSize,
        syncJob.requestedByCompanyUserId,
      );

      const totalRecordsSaved = result.recordsCreated + result.recordsUpdated;
      if (result.status === 'FAILED') {
        await this.attendanceSyncJobRepository.save({
          id: syncJob.id,
          resultStatus: result.status,
          totalRecordsPulled: result.recordsReceived,
          totalRecordsSaved,
          metadata: {
            ...toObject(syncJob.metadata),
            totalMatches: result.totalMatches,
            pagesProcessed: result.pagesProcessed,
            validPunchRecords: result.validPunchRecords,
            skippedSystemEvents: result.skippedSystemEvents,
            recordsCreated: result.recordsCreated,
            recordsUpdated: result.recordsUpdated,
            recordsSkipped: result.recordsSkipped,
            recordsFailed: result.recordsFailed,
            duplicatesSkipped: result.duplicatesSkipped,
            unmappedEmployees: result.unmappedEmployees,
            inserted: result.inserted,
          },
        });
        throw new Error(result.errorMessage || 'Attendance sync failed');
      }

      await this.attendanceSyncJobRepository.save({
        id: syncJob.id,
        activeJobKey: null,
        status: HikvisionAttendanceSyncJobStatusEnum.COMPLETED,
        resultStatus: result.status,
        completedAt: new Date(),
        totalRecordsPulled: result.recordsReceived,
        totalRecordsSaved,
        errorMessage: result.errorMessage,
        metadata: {
          ...toObject(syncJob.metadata),
          totalMatches: result.totalMatches,
          pagesProcessed: result.pagesProcessed,
          validPunchRecords: result.validPunchRecords,
          skippedSystemEvents: result.skippedSystemEvents,
          recordsCreated: result.recordsCreated,
          recordsUpdated: result.recordsUpdated,
          recordsSkipped: result.recordsSkipped,
          recordsFailed: result.recordsFailed,
          duplicatesSkipped: result.duplicatesSkipped,
          unmappedEmployees: result.unmappedEmployees,
          inserted: result.inserted,
        },
      });

      return {
        sync_job_id: syncJob.id,
        status: HikvisionAttendanceSyncJobStatusEnum.COMPLETED,
        result_status: result.status,
        total_records_pulled: result.recordsReceived,
        total_records_saved: totalRecordsSaved,
        valid_punch_records: result.validPunchRecords,
        skipped_system_events: result.skippedSystemEvents,
        duplicates_skipped: result.duplicatesSkipped,
        unmapped_employees: result.unmappedEmployees,
      };
    } catch (error) {
      const errorMessage = (error as Error).message;
      const hasRetryRemaining =
        !(error instanceof ForbiddenException) &&
        attemptInfo.attemptsMade + 1 < attemptInfo.attempts;
      if (hasRetryRemaining) {
        await this.attendanceSyncJobRepository.save({
          id: syncJob.id,
          status: HikvisionAttendanceSyncJobStatusEnum.PENDING,
          completedAt: null,
          errorMessage: `Retry scheduled: ${errorMessage}`,
        });
      } else {
        await this.failAttendanceSyncJob(syncJob.id, errorMessage);
      }
      throw error;
    }
  }

  private async syncByCondition(
    companyId: number,
    device: AttendanceDevice,
    condition: AcsEventCondDto,
    options: SyncByConditionOptions,
  ): Promise<AttendanceSyncByConditionResult> {
    const normalized = await this.normalizeCondition(
      companyId,
      device.id,
      condition,
    );
    const syncStartedAt = new Date();
    const counters = attendanceSyncCounters();

    let status: AttendanceSyncStatus = 'SUCCESS';
    let failureReason: string | null = null;
    const rawLogIds = new Set<number>();

    this.logger.log(
      `Attendance sync started for device ${device.id}: start=${normalized.startTime ?? 'n/a'}, end=${normalized.endTime ?? 'n/a'}, employeeNo=${normalized.employeeNoString ?? 'ALL'}, maxResults=${normalized.maxResults ?? this.defaultAttendancePageSize}`,
    );

    for (const window of this.buildAttendanceSearchWindows(
      device,
      normalized,
    )) {
      const pulled = await this.pullAttendanceWindow(
        companyId,
        device,
        window,
        rawLogIds,
      );

      for (const key of Object.keys(counters) as (keyof SyncAccumulator)[]) {
        counters[key] += pulled.counters[key];
      }

      if (pulled.failureReason) {
        failureReason =
          window.startTime && window.endTime
            ? `${pulled.failureReason} (${window.startTime} to ${window.endTime})`
            : pulled.failureReason;
        status = counters.recordsReceived > 0 ? 'PARTIAL' : 'FAILED';
        break;
      }
      if (pulled.counters.recordsFailed > 0) status = 'PARTIAL';
    }

    if (
      normalized.startTime &&
      normalized.endTime &&
      rawLogIds.size > 0 &&
      options.queueAttendanceRecalculation !== false
    ) {
      try {
        await this.processSyncedAttendance({
          companyId,
          deviceId: device.id,
          employeeNo: normalized.employeeNoString ?? null,
          startTime: normalized.startTime,
          endTime: normalized.endTime,
          requestedByCompanyUserId: options.requestedByCompanyUserId ?? null,
          totals: counters,
          rawLogIds: [...rawLogIds],
        });
      } catch (error) {
        failureReason =
          failureReason ||
          `Attendance summary updates did not complete: ${(error as Error).message}`;
        if (status === 'SUCCESS') {
          status = 'PARTIAL';
        }
      }
    }

    if (
      status === 'SUCCESS' &&
      options.updateSyncCursor &&
      normalized.endTime
    ) {
      try {
        await this.markDeviceAttendanceSynced(device, normalized.endTime);
      } catch (error) {
        failureReason = `Attendance records were saved, but last_sync_at could not be updated: ${(error as Error).message}`;
        status = 'PARTIAL';
      }
    }

    const syncCompletedAt = new Date();

    await this.persistSyncLogSafe({
      companyId,
      deviceId: device.id,
      status,
      counters,
      startedAt: syncStartedAt,
      completedAt: syncCompletedAt,
      failureReason,
      metadata: {
        trigger: options.trigger,
        searchID: normalized.searchID ?? null,
        startTime: normalized.startTime ?? null,
        endTime: normalized.endTime ?? null,
        employeeNo: normalized.employeeNoString ?? null,
        eventAttribute:
          normalized.eventAttribute ?? this.attendanceEventAttribute,
        maxResults: normalized.maxResults ?? this.defaultAttendancePageSize,
      },
    });

    this.logger.log(
      `Attendance sync completed for device ${device.id}: status=${status}, totalMatches=${counters.totalMatches}, totalFetched=${counters.recordsReceived}, inserted=${counters.recordsCreated}, duplicatesSkipped=${counters.recordsSkipped}, unmappedEmployees=${counters.unmappedEmployees}`,
    );

    return {
      success: status !== 'FAILED',
      deviceId: device.id,
      startTime: normalized.startTime ?? null,
      endTime: normalized.endTime ?? null,
      totalMatches: counters.totalMatches,
      pagesProcessed: counters.pagesProcessed,
      recordsReceived: counters.recordsReceived,
      totalFetched: counters.recordsReceived,
      validPunchRecords: counters.validPunchRecords,
      skippedSystemEvents: counters.skippedSystemEvents,
      recordsCreated: counters.recordsCreated,
      recordsUpdated: counters.recordsUpdated,
      recordsSkipped: counters.recordsSkipped,
      recordsFailed: counters.recordsFailed,
      duplicatesSkipped: counters.recordsSkipped,
      unmappedEmployees: counters.unmappedEmployees,
      inserted: counters.recordsCreated,
      status,
      errorMessage: failureReason,
      startedAt: syncStartedAt.toISOString(),
      completedAt: syncCompletedAt.toISOString(),
    };
  }

  private *buildAttendanceSearchWindows(
    device: AttendanceDevice,
    condition: AcsEventCondDto,
  ): Generator<AcsEventCondDto> {
    if (!condition.startTime || !condition.endTime) {
      yield condition;
      return;
    }

    const timezone = device.timezone?.trim() || 'UTC';
    const end = Date.parse(condition.endTime);
    let start = Date.parse(condition.startTime);
    let window = condition;
    while (end - start >= this.attendanceSearchWindowMs + 1000) {
      const nextStart =
        Math.floor((start + this.attendanceSearchWindowMs) / 1000) * 1000;
      // Reuse the boundary so punches with subsecond timestamps are covered.
      const boundary = this.formatDateForDevice(new Date(nextStart), timezone);
      yield {
        ...window,
        endTime: boundary,
      };
      start = nextStart;
      window = {
        ...condition,
        searchID: buildAttendanceDeviceSearchId('attendance_sync', device.id),
        searchResultPosition: 0,
        startTime: boundary,
      };
    }
    yield window;
  }

  private async pullAttendanceWindow(
    companyId: number,
    device: AttendanceDevice,
    condition: AcsEventCondDto,
    rawLogIds: Set<number>,
  ) {
    const counters = attendanceSyncCounters();

    let cursor = condition.searchResultPosition ?? 0;
    let pageNumber = 1;
    let failureReason: string | null = null;
    const visitedCursors = new Set<number>();

    const totalNumHint = await this.fetchTotalMatchesHint(
      companyId,
      device.id,
      condition,
    );
    if (totalNumHint !== null) {
      counters.totalMatches = totalNumHint;
      this.logger.log(
        `Attendance sync total matches hint for device ${device.id}: ${totalNumHint}`,
      );
    }

    while (true) {
      if (pageNumber > this.maxAttendancePaginationPages) {
        failureReason = `Attendance sync aborted after ${this.maxAttendancePaginationPages} pages to prevent an infinite pagination loop`;
        this.logger.warn(failureReason);
        break;
      }

      if (visitedCursors.has(cursor)) {
        failureReason = `Attendance sync detected a repeated searchResultPosition (${cursor}) and stopped to prevent an infinite pagination loop`;
        this.logger.warn(failureReason);
        break;
      }
      visitedCursors.add(cursor);

      const pagedCond: AcsEventCondDto = {
        ...condition,
        searchResultPosition: cursor,
      };

      this.logger.log(
        `Fetching attendance sync page ${pageNumber} for device ${device.id} at position ${cursor}`,
      );

      let response: {
        status: number;
        ok: boolean;
        raw: string;
        parsed: Record<string, unknown> | string;
      };
      try {
        response = await this.requestAcsEventsWithRetry(companyId, device.id, {
          AcsEventCond: pagedCond,
        });
      } catch (error) {
        failureReason = `Device connection failure on attendance sync page ${pageNumber}: ${(error as Error).message}`;
        this.logger.warn(
          `Attendance sync page ${pageNumber} failed: ${failureReason}`,
        );
        break;
      }

      if (!response.ok) {
        failureReason = this.buildAcsEventRequestFailureMessage(
          response.status,
          pageNumber,
        );
        this.logger.warn(
          `Attendance sync page ${pageNumber} failed: ${failureReason}`,
        );
        break;
      }

      let parsedPage: ParsedAcsEventPage;
      try {
        parsedPage = this.parseAcsEventPage(response.parsed);
      } catch (error) {
        failureReason = `Invalid Hikvision response on attendance sync page ${pageNumber}: ${(error as Error).message}`;
        this.logger.warn(failureReason);
        break;
      }

      counters.totalMatches = Math.max(
        counters.totalMatches,
        parsedPage.totalMatches,
      );

      let persisted: PersistResult;
      try {
        persisted = await this.persistAttendanceEvents(
          device,
          parsedPage.infoList,
        );
      } catch (error) {
        failureReason = `Failed to persist attendance sync page ${pageNumber}: ${(error as Error).message}`;
        this.logger.warn(failureReason);
        break;
      }

      counters.pagesProcessed += 1;
      counters.recordsReceived += persisted.received;
      counters.validPunchRecords += persisted.validPunchRecords;
      counters.skippedSystemEvents += persisted.skippedSystemEvents;
      counters.recordsCreated += persisted.created;
      counters.recordsSkipped += persisted.skipped;
      counters.recordsFailed += persisted.failed;
      counters.recordsUpdated += persisted.updated;
      counters.unmappedEmployees += persisted.unmappedEmployees;
      for (const rawLogId of persisted.rawLogIds) rawLogIds.add(rawLogId);

      this.logger.log(
        `Attendance sync page ${pageNumber} fetched for device ${device.id}: pageMatches=${parsedPage.numOfMatches}, totalMatches=${parsedPage.totalMatches}, inserted=${persisted.created}, updated=${persisted.updated}, duplicatesSkipped=${persisted.skipped}, unmappedEmployees=${persisted.unmappedEmployees}`,
      );

      const fetchedOnPage = parsedPage.infoList.length;
      const pageStep =
        fetchedOnPage ||
        parsedPage.numOfMatches ||
        condition.maxResults ||
        this.defaultAttendancePageSize;
      const nextCursor = cursor + pageStep;
      const stopByStatus =
        parsedPage.responseStatusStrg.toUpperCase() !== 'MORE';
      const stopByTotal =
        parsedPage.totalMatches > 0 && nextCursor >= parsedPage.totalMatches;
      const stopByReceived =
        counters.totalMatches > 0 &&
        counters.recordsReceived >= counters.totalMatches;
      const stopByEmpty = fetchedOnPage === 0;

      if (
        stopByEmpty &&
        parsedPage.responseStatusStrg.toUpperCase() === 'MORE'
      ) {
        failureReason =
          'Hikvision returned MORE with an empty InfoList, stopping pagination to prevent an infinite loop';
        this.logger.warn(failureReason);
      }

      if (stopByStatus || stopByTotal || stopByReceived || stopByEmpty) {
        break;
      }

      if (pageStep <= 0) {
        failureReason =
          'Device returned MORE while page size was 0, stopping to avoid an infinite pagination loop';
        this.logger.warn(failureReason);
        break;
      }

      cursor = nextCursor;
      pageNumber += 1;
    }

    return { counters, failureReason };
  }

  private async persistAttendanceEvents(
    device: AttendanceDevice,
    events: Record<string, unknown>[],
  ): Promise<PersistResult> {
    const counters: PersistResult = {
      received: events.length,
      validPunchRecords: 0,
      skippedSystemEvents: 0,
      created: 0,
      skipped: 0,
      failed: 0,
      updated: 0,
      unmappedEmployees: 0,
      rawLogIds: [],
    };

    if (events.length === 0) {
      return counters;
    }

    const attendanceEvents = events.filter((event) =>
      this.isValidPunchEvent(event),
    );
    counters.skippedSystemEvents = events.length - attendanceEvents.length;
    counters.validPunchRecords = attendanceEvents.length;
    if (attendanceEvents.length === 0) {
      return counters;
    }

    const mappedRows = await this.mapEventsToRows(device, attendanceEvents);
    const eventKeys = [...new Set(mappedRows.map((row) => row.eventKey))];
    const existingRows = eventKeys.length
      ? await this.attendanceLogRepository.find({
          where: { eventKey: In(eventKeys) },
        })
      : [];
    const existingByEventKey = new Map(
      existingRows.map((row) => [row.eventKey, row]),
    );

    for (const mapped of mappedRows) {
      try {
        if (!mapped.isEmployeeMapped) {
          counters.unmappedEmployees += 1;
        }

        const existing =
          existingByEventKey.get(mapped.eventKey) ??
          (await this.findExistingAttendanceLog(mapped));

        if (existing) {
          const didUpdate = await this.applyAttendanceLogChanges(
            existing,
            mapped,
          );
          if (didUpdate) {
            counters.updated += 1;
          } else {
            counters.skipped += 1;
          }
          if (
            didUpdate ||
            !existing.processedAt ||
            existing.processingStatus ===
              AttendanceRawLogProcessingStatusEnum.FAILED
          ) {
            counters.rawLogIds.push(existing.id);
          }
          continue;
        }

        const rawLog = await this.attendanceLogRepository.save(
          this.attendanceLogRepository.create({
            companyId: mapped.companyId,
            branchId: mapped.branchId,
            deviceId: mapped.deviceId,
            employeeId: mapped.employeeId,
            isEmployeeMapped: mapped.isEmployeeMapped,
            employeeNo: mapped.employeeNo,
            employeeName: mapped.employeeName,
            cardNo: mapped.cardNo,
            eventTime: mapped.eventTime,
            major: mapped.major,
            minor: mapped.minor,
            eventType: mapped.eventType,
            attendanceStatus: mapped.attendanceStatus,
            verifyMode: mapped.verifyMode,
            doorNo: mapped.doorNo,
            cardReaderNo: mapped.cardReaderNo,
            cardReaderKind: mapped.cardReaderKind,
            serialNo: mapped.serialNo,
            deviceTime: mapped.deviceTime,
            deviceNo: mapped.deviceNo,
            remoteHostAddr: mapped.remoteHostAddr,
            netUser: mapped.netUser,
            userType: mapped.userType,
            statusValue: mapped.statusValue,
            eventKey: mapped.eventKey,
            processingStatus: mapped.processingStatus,
            payloadHash: mapped.payloadHash,
            receivedAt: mapped.receivedAt,
            sourceTimezone: mapped.sourceTimezone,
            rawPayload: mapped.rawPayload,
          }),
        );
        counters.rawLogIds.push(rawLog.id);
        counters.created += 1;
      } catch (error) {
        if (isDuplicateDbError(error)) {
          counters.skipped += 1;
          continue;
        }

        counters.failed += 1;
        this.logger.warn(
          `Skipping failed attendance row: ${(error as Error).message}`,
        );
      }
    }

    return counters;
  }

  private async findExistingAttendanceLog(
    mapped: MappedAttendanceRow,
  ): Promise<HikvisionAttendanceLog | null> {
    const byEventKey = await this.attendanceLogRepository.findOne({
      where: {
        eventKey: mapped.eventKey,
      },
    });
    if (byEventKey) {
      return byEventKey;
    }

    return this.attendanceLogRepository.findOne({
      where: {
        deviceId: mapped.deviceId,
        employeeNo: mapped.employeeNo,
        eventTime: mapped.eventTime,
        major: mapped.major,
        minor: mapped.minor,
        cardReaderNo:
          mapped.cardReaderNo === null ? IsNull() : mapped.cardReaderNo,
        doorNo: mapped.doorNo === null ? IsNull() : mapped.doorNo,
      },
    });
  }

  private async applyAttendanceLogChanges(
    existing: HikvisionAttendanceLog,
    mapped: MappedAttendanceRow,
  ): Promise<boolean> {
    // Re-fetching old device events after an unlink must not rewrite their
    // already-processed historical linkage.
    if (
      existing.processedAt &&
      existing.isEmployeeMapped &&
      !mapped.isEmployeeMapped
    ) {
      return false;
    }
    let changed = false;

    const applyString = <K extends keyof HikvisionAttendanceLog>(
      key: K,
      value: string | null,
      options: { onlyWhenMissing?: boolean } = {},
    ) => {
      if (!value) {
        return;
      }

      const current = existing[key];
      const currentValue =
        typeof current === 'string' ? current.trim() : current;
      if (options.onlyWhenMissing) {
        if (
          currentValue === null ||
          currentValue === undefined ||
          currentValue === ''
        ) {
          existing[key] = value as HikvisionAttendanceLog[K];
          changed = true;
        }
        return;
      }

      if (currentValue !== value) {
        existing[key] = value as HikvisionAttendanceLog[K];
        changed = true;
      }
    };

    const applyBoolean = <K extends keyof HikvisionAttendanceLog>(
      key: K,
      value: boolean,
    ) => {
      const current = existing[key];
      if (current !== value) {
        existing[key] = value as HikvisionAttendanceLog[K];
        changed = true;
      }
    };

    const applyNumber = <K extends keyof HikvisionAttendanceLog>(
      key: K,
      value: number | null,
      options: { onlyWhenMissing?: boolean } = {},
    ) => {
      if (value === null || value === undefined) {
        return;
      }

      const current = existing[key];
      if (options.onlyWhenMissing) {
        if (current === null || current === undefined) {
          existing[key] = value as HikvisionAttendanceLog[K];
          changed = true;
        }
        return;
      }

      if (current !== value) {
        existing[key] = value as HikvisionAttendanceLog[K];
        changed = true;
      }
    };

    const wasMapped = existing.isEmployeeMapped;

    applyNumber('employeeId', mapped.employeeId);
    applyBoolean('isEmployeeMapped', mapped.isEmployeeMapped);
    applyString('employeeNo', mapped.employeeNo, { onlyWhenMissing: true });

    if (!wasMapped && mapped.isEmployeeMapped) {
      existing.processingStatus = AttendanceRawLogProcessingStatusEnum.PENDING;
      existing.processedAt = null;
      existing.lastProcessingError = null;
      changed = true;
    } else if (
      existing.processingStatus ===
        AttendanceRawLogProcessingStatusEnum.PENDING &&
      !mapped.isEmployeeMapped
    ) {
      existing.processingStatus =
        AttendanceRawLogProcessingStatusEnum.UNMATCHED_EMPLOYEE;
      existing.processedAt = null;
      existing.lastProcessingError = null;
      changed = true;
    }

    if (!changed) {
      return false;
    }

    await this.attendanceLogRepository.save(existing);
    return true;
  }

  private mapEventToRow(
    device: AttendanceDevice,
    item: Record<string, unknown>,
    employeeId: number | null,
  ): MappedAttendanceRow {
    const major = toNullableNumber(item.major) ?? this.attendanceMajorCode;
    const minor = toNullableNumber(item.minor) ?? 0;
    const eventTime = this.parseDeviceEventTime(item.time, device.timezone);
    const employeeNo = this.resolveAttendanceEmployeeNo(item);
    const isEmployeeMapped = employeeId !== null;
    const payloadHash = createAttendanceHash(item);

    return {
      companyId: device.companyId,
      branchId: device.branchId ?? null,
      deviceId: device.id,
      employeeId,
      isEmployeeMapped,
      employeeNo,
      employeeName: toNullableString(item.name ?? item.employeeName),
      cardNo: toNullableString(item.cardNo),
      eventTime,
      major,
      minor,
      eventType: this.mapEventType(major, minor),
      attendanceStatus: this.toAttendanceStatus(item.attendanceStatus),
      verifyMode: toNullableString(item.currentVerifyMode ?? item.verifyMode),
      doorNo: toNullableNumber(item.doorNo),
      cardReaderNo: toNullableNumber(item.cardReaderNo),
      cardReaderKind: toNullableString(item.cardReaderKind),
      serialNo: toNullableString(item.serialNo),
      deviceTime: this.parseDeviceEventTime(
        item.deviceTime ?? item.time,
        device.timezone,
      ),
      deviceNo: toNullableString(item.deviceNo),
      remoteHostAddr: toNullableString(item.remoteHostAddr),
      netUser: toNullableString(item.netUser),
      userType: toNullableString(item.userType),
      statusValue: toNullableNumber(item.statusValue),
      eventKey: this.buildAttendanceEventKey(
        device.id,
        employeeNo,
        eventTime,
        major,
        minor,
        toNullableString(item.serialNo),
        toNullableNumber(item.doorNo),
      ),
      processingStatus: isEmployeeMapped
        ? AttendanceRawLogProcessingStatusEnum.PENDING
        : AttendanceRawLogProcessingStatusEnum.UNMATCHED_EMPLOYEE,
      payloadHash,
      receivedAt: new Date(),
      sourceTimezone: device.timezone ?? null,
      rawPayload: item,
    };
  }

  private async mapEventsToRows(
    device: AttendanceDevice,
    events: Record<string, unknown>[],
  ): Promise<MappedAttendanceRow[]> {
    const employeeNumbers = [
      ...new Set(
        events
          .map((event) => this.resolveAttendanceEmployeeNo(event))
          .filter((employeeNo) => employeeNo.length > 0),
      ),
    ];
    const employeeMappings = await this.resolveEmployeeMappings(
      device.companyId,
      device.id,
      employeeNumbers,
    );

    return events.map((event) =>
      this.mapEventToRow(
        device,
        event,
        employeeMappings.get(this.resolveAttendanceEmployeeNo(event)) ?? null,
      ),
    );
  }

  private async resolveEmployeeMappings(
    companyId: number,
    deviceId: number,
    employeeNumbers: string[],
  ): Promise<Map<string, number>> {
    if (employeeNumbers.length === 0) {
      return new Map();
    }

    const mapping = new Map<string, number>();
    for (const employeeNo of employeeNumbers) {
      const result = await this.attendanceEmployeeResolver.resolveEmployeeId(
        companyId,
        employeeNo,
        deviceId,
      );
      if (result.employeeId && !mapping.has(employeeNo)) {
        mapping.set(employeeNo, result.employeeId);
      }
    }

    return mapping;
  }

  private buildAttendanceEventKey(
    deviceId: number,
    employeeNo: string,
    eventTime: Date,
    major: number,
    minor: number,
    serialNo: string | null,
    doorNo: number | null,
  ): string {
    const normalizedSerialNo = serialNo?.trim();
    if (normalizedSerialNo) {
      return `device:${deviceId}:serial:${normalizedSerialNo}`;
    }

    const safeEmployeeNo = employeeNo.trim() || 'UNKNOWN';
    const safeDoorNo = doorNo === null ? 'NULL' : String(doorNo);
    return [
      `device:${deviceId}`,
      `employee:${safeEmployeeNo}`,
      `time:${eventTime.toISOString()}`,
      `major:${major}`,
      `minor:${minor}`,
      `door:${safeDoorNo}`,
    ].join('|');
  }

  private isValidPunchEvent(item: Record<string, unknown>): boolean {
    const eventTime = toNullableDate(item.time);
    const major = toNullableNumber(item.major);
    const minor = toNullableNumber(item.minor);

    if (!eventTime || (major !== null && major !== this.attendanceMajorCode)) {
      return false;
    }

    if (this.hasAttendanceIdentity(item)) {
      return true;
    }

    return minor !== null && this.supportedAttendanceMinorCodes.has(minor);
  }

  private resolveAttendanceEmployeeNo(item: Record<string, unknown>): string {
    const candidates = [
      item.employeeNoString,
      item.employeeNo,
      item.empNo,
      item.employee_id,
      item.employeeId,
    ];

    for (const candidate of candidates) {
      const value = this.ensureEmployeeNo(candidate);
      if (value) {
        return value;
      }
    }

    return '';
  }

  private hasAttendanceIdentity(item: Record<string, unknown>): boolean {
    return Boolean(
      this.resolveAttendanceEmployeeNo(item) ||
      toNullableString(item.cardNo) ||
      toNullableString(item.name ?? item.employeeName),
    );
  }

  private mapEventType(major: number, minor: number): string {
    if (major === this.attendanceMajorCode) {
      if (minor === 38) {
        return 'VALID_FINGERPRINT_OR_CARD_OR_PASSWORD_ACCESS';
      }
      if (minor === 0) {
        return 'ACCESS_CONTROL_EVENT';
      }

      return `UNKNOWN_MINOR_${minor}`;
    }

    return `UNKNOWN_MAJOR_${major}`;
  }

  private toAttendanceStatus(value: unknown): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    const text = toDisplayString(value);
    return text.trim() ? text : null;
  }

  private parseAcsEventPage(
    parsedPayload: Record<string, unknown> | string,
  ): ParsedAcsEventPage {
    if (typeof parsedPayload === 'string') {
      const raw = parsedPayload.trim();
      if (!raw) {
        throw new BadRequestException('Empty Hikvision response body');
      }

      throw new BadRequestException('Invalid Hikvision response payload');
    }

    const payload = toObject(parsedPayload);
    if (Object.keys(payload).length === 0) {
      throw new BadRequestException('Empty Hikvision response payload');
    }

    const root = toObject(
      payload.AcsEventSearchResult ?? payload.AcsEvent ?? payload,
    );
    if (Object.keys(root).length === 0) {
      throw new BadRequestException('Invalid Hikvision AcsEvent response');
    }

    const rawInfoList =
      root.InfoList ?? root.infoList ?? root.MatchList ?? root.matchList ?? [];
    const infoList = this.toObjectArray(rawInfoList);

    return {
      searchID: toDisplayString(root.searchID).trim() || 'attendance_sync',
      responseStatusStrg:
        toDisplayString(
          root.responseStatusStrg ?? root.responseStatus,
        ).trim() || 'OK',
      numOfMatches: toNullableNumber(root.numOfMatches) ?? infoList.length,
      totalMatches: toNullableNumber(root.totalMatches) ?? infoList.length,
      infoList,
      raw: root,
    };
  }

  private async normalizeCondition(
    companyId: number,
    deviceId: number,
    payload: AcsEventCondDto,
  ): Promise<AcsEventCondDto> {
    const maxResultsRaw = this.ensurePositiveInteger(
      payload.maxResults ?? this.defaultAttendancePageSize,
      'maxResults',
    );
    const maxResults = await this.resolveEffectiveMaxResults(
      companyId,
      deviceId,
      maxResultsRaw,
    );
    const searchResultPosition = this.ensureNonNegativeInteger(
      payload.searchResultPosition ?? 0,
      'searchResultPosition',
    );

    if (payload.startTime && payload.endTime) {
      this.ensureIsoRange(payload.startTime, payload.endTime);
    }

    return {
      searchID: buildAttendanceDeviceSearchId(
        payload.searchID?.trim() || 'attendance_sync',
        deviceId,
      ),
      searchResultPosition,
      maxResults,
      major: this.ensureNonNegativeInteger(
        payload.major ?? this.attendanceMajorCode,
        'major',
      ),
      minor: this.ensureNonNegativeInteger(payload.minor ?? 0, 'minor'),
      eventAttribute:
        payload.eventAttribute?.trim() || this.attendanceEventAttribute,
      employeeNoString: payload.employeeNoString
        ? this.ensureEmployeeNo(payload.employeeNoString)
        : undefined,
      startTime: payload.startTime,
      endTime: payload.endTime,
    };
  }

  private async resolveEffectiveMaxResults(
    companyId: number,
    deviceId: number,
    requestedMaxResults: number,
  ): Promise<number> {
    const capability = await this.fetchMaxResultsCapability(
      companyId,
      deviceId,
    );
    const limits = [requestedMaxResults, this.absoluteAttendancePageSize];
    if (capability && capability > 0) {
      limits.push(capability);
    }

    return Math.min(...limits);
  }

  private async fetchMaxResultsCapability(
    companyId: number,
    deviceId: number,
  ): Promise<number | null> {
    try {
      const response =
        await this.hikvisionAccessControlService.getAcsEventCapabilities(
          companyId,
          deviceId,
        );

      if (!response.ok) {
        return null;
      }

      return this.resolveMaxResultsCapability(toObject(response.parsed));
    } catch {
      return null;
    }
  }

  private resolveMaxResultsCapability(
    payload: Record<string, unknown>,
  ): number | null {
    const candidates = [
      'maxResults',
      'maxSearchResults',
      'maxAcsEventSearchNum',
      'maxAcsEventNum',
      'searchMaxNum',
      'searchMaxResults',
    ];

    const value = this.findFirstNumericDeep(payload, candidates);
    if (!value || value < 1) {
      return null;
    }

    return value;
  }

  private async fetchTotalMatchesHint(
    companyId: number,
    deviceId: number,
    condition: AcsEventCondDto,
  ): Promise<number | null> {
    try {
      const response =
        await this.hikvisionAccessControlService.getAcsEventTotalNum(
          companyId,
          deviceId,
          { AcsEventCond: condition },
        );

      if (!response.ok) {
        return null;
      }

      const payload = toObject(response.parsed);
      const root = toObject(
        payload.AcsEventTotalNum ?? payload.AcsEvent ?? payload,
      );
      const total = this.findFirstNumericDeep(root, [
        'totalNum',
        'totalMatches',
        'numOfMatches',
      ]);
      return total && total > 0 ? total : null;
    } catch {
      return null;
    }
  }

  private buildAcsEventRequestFailureMessage(
    statusCode: number,
    pageNumber: number,
  ): string {
    if (statusCode === 401 || statusCode === 403) {
      return `Authentication failure on attendance sync page ${pageNumber}: HTTP ${statusCode}`;
    }

    if (statusCode >= 500) {
      return `Hikvision device returned HTTP ${statusCode} on attendance sync page ${pageNumber}`;
    }

    return `AcsEvent request failed on attendance sync page ${pageNumber} with HTTP ${statusCode}`;
  }

  private async processSyncedAttendance(input: {
    companyId: number;
    deviceId: number;
    employeeNo: string | null;
    startTime: string;
    endTime: string;
    requestedByCompanyUserId: number | null;
    totals: SyncAccumulator;
    rawLogIds: number[];
  }): Promise<void> {
    const employeeId = input.employeeNo
      ? ((
          await this.resolveEmployeeMappings(input.companyId, input.deviceId, [
            input.employeeNo,
          ])
        ).get(input.employeeNo) ?? null)
      : null;

    const result = await this.attendanceRecalculationService.processDeviceLogs({
      companyId: input.companyId,
      employeeId,
      deviceId: input.deviceId,
      dateFrom: addDaysToDateOnly(this.toDateOnly(input.startTime), -1),
      dateTo: this.toDateOnly(input.endTime),
      requestedByCompanyUserId: input.requestedByCompanyUserId,
      rawLogIds: input.rawLogIds,
      metadata: {
        source: 'hikvision_attendance_sync',
        employeeNo: input.employeeNo,
        totalMatches: input.totals.totalMatches,
        pagesProcessed: input.totals.pagesProcessed,
        inserted: input.totals.recordsCreated,
        updated: input.totals.recordsUpdated,
        duplicatesSkipped: input.totals.recordsSkipped,
        unmappedEmployees: input.totals.unmappedEmployees,
      },
    });
    if (result.status !== AttendanceProcessingJobStatusEnum.SUCCESS) {
      throw new Error(result.error);
    }
  }

  private async requestAcsEventsWithRetry(
    companyId: number,
    deviceId: number,
    payload: Record<string, unknown>,
    retries = 2,
  ) {
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= retries) {
      try {
        const response =
          await this.hikvisionAccessControlService.searchAcsEvents(
            companyId,
            deviceId,
            payload,
          );
        const retryableStatus =
          response.status === 429 || response.status >= 500;
        if (!retryableStatus || attempt >= retries) {
          return response;
        }
      } catch (error) {
        lastError = error;
        if (attempt >= retries) {
          break;
        }
      }
      await sleep((attempt + 1) * 250);
      attempt += 1;
    }

    throw lastError;
  }

  private parseDeviceEventTime(value: unknown, timezone?: string | null): Date {
    const normalized = toDisplayString(value).trim();
    if (!normalized) {
      throw new BadRequestException('Invalid or missing time value');
    }

    // Device timestamps with an explicit offset or UTC marker are already
    // unambiguous. Interpret offset-free timestamps in the configured device
    // timezone rather than the API server's local timezone.
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(normalized)) {
      return this.parseDateOrFail(normalized, 'time');
    }

    const localParts = normalized.match(
      /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/,
    );
    if (!localParts) {
      return this.parseDateOrFail(normalized, 'time');
    }

    const [year, month, day, hour, minute, second] = localParts
      .slice(1, 7)
      .map(Number);
    const milliseconds = Number((localParts[7] ?? '').padEnd(3, '0'));
    const utcGuess = Date.UTC(
      year,
      month - 1,
      day,
      hour,
      minute,
      second,
      milliseconds,
    );
    const selectedTimezone = timezone?.trim() || 'UTC';
    this.ensureValidTimeZone(selectedTimezone);

    let candidate = new Date(utcGuess);
    for (let iteration = 0; iteration < 2; iteration += 1) {
      const offsetMinutes = this.getTimezoneOffsetMinutes(
        candidate,
        selectedTimezone,
      );
      candidate = new Date(utcGuess - offsetMinutes * 60_000);
    }
    return candidate;
  }

  private getTimezoneOffsetMinutes(date: Date, timezone: string): number {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const values = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );
    const localAsUtc = Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day),
      Number(values.hour),
      Number(values.minute),
      Number(values.second),
    );
    return Math.round((localAsUtc - date.getTime()) / 60_000);
  }

  private async persistSyncLogSafe(input: {
    companyId: number;
    deviceId: number;
    status: AttendanceSyncStatus;
    counters: SyncAccumulator;
    startedAt: Date;
    completedAt: Date;
    failureReason: string | null;
    metadata: Record<string, unknown>;
  }) {
    try {
      await this.hikvisionSyncLogRepository.save(
        this.hikvisionSyncLogRepository.create({
          companyId: input.companyId,
          deviceId: input.deviceId,
          syncType: HikvisionSyncLogTypeEnum.ATTENDANCE,
          direction: HikvisionSyncLogDirectionEnum.PULL,
          status: this.toSyncLogStatus(input.status),
          startedAt: input.startedAt,
          completedAt: input.completedAt,
          recordsReceived: input.counters.recordsReceived,
          recordsProcessed:
            input.counters.recordsCreated +
            input.counters.recordsUpdated +
            input.counters.recordsSkipped,
          recordsCreated: input.counters.recordsCreated,
          recordsUpdated: input.counters.recordsUpdated,
          recordsFailed: input.counters.recordsFailed,
          errorMessage: input.failureReason,
          metadata: {
            ...input.metadata,
            totalMatches: input.counters.totalMatches,
            pagesProcessed: input.counters.pagesProcessed,
            validPunchRecords: input.counters.validPunchRecords,
            skippedSystemEvents: input.counters.skippedSystemEvents,
            recordsSkipped: input.counters.recordsSkipped,
            duplicatesSkipped: input.counters.recordsSkipped,
            unmappedEmployees: input.counters.unmappedEmployees,
          },
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Skipping hikvision_sync_logs insert: ${(error as Error).message}`,
      );
    }
  }

  private toSyncLogStatus(
    status: AttendanceSyncStatus,
  ): HikvisionSyncLogStatusEnum {
    if (status === 'FAILED') return HikvisionSyncLogStatusEnum.FAILED;
    if (status === 'PARTIAL') return HikvisionSyncLogStatusEnum.PARTIAL;
    return HikvisionSyncLogStatusEnum.SUCCESS;
  }

  private async markDeviceAttendanceSynced(
    device: AttendanceDevice,
    syncedThrough: string,
  ): Promise<void> {
    const syncedAt = this.parseDateOrFail(syncedThrough, 'endTime');
    const currentAttendanceSyncAt = this.extractAttendanceLastSyncAt(device);

    if (
      currentAttendanceSyncAt &&
      currentAttendanceSyncAt.getTime() <= Date.now() &&
      syncedAt.getTime() <= currentAttendanceSyncAt.getTime()
    ) {
      return;
    }

    const metadata = toObject(device.metadata);
    const hikvision = toObject(metadata.hikvision);
    const attendance = toObject(hikvision.attendance);

    device.lastSyncAt = syncedAt;
    device.metadata = {
      ...metadata,
      hikvision: {
        ...hikvision,
        attendance: {
          ...attendance,
          last_sync_at: syncedAt.toISOString(),
        },
      },
    };

    await this.deviceRepository.save(device);
  }

  private buildAutomaticSyncRange(
    device: AttendanceDevice,
    now: Date,
    options: Pick<
      AutomaticAttendanceSyncWindowOptions,
      'startTime' | 'endTime'
    > = {},
  ): { startTime: string; endTime: string } | null {
    const selectedTimezone = device.timezone?.trim() || 'UTC';
    this.ensureValidTimeZone(selectedTimezone);

    const rangeStartLimit = this.parseOptionalDateOrFail(
      options.startTime,
      'automatic attendance sync startTime',
    );
    const rangeEndLimit = this.parseOptionalDateOrFail(
      options.endTime,
      'automatic attendance sync endTime',
    );

    if (
      rangeStartLimit &&
      rangeEndLimit &&
      rangeEndLimit.getTime() <= rangeStartLimit.getTime()
    ) {
      throw new BadRequestException(
        'automatic attendance sync endTime must be greater than startTime',
      );
    }

    const endAt =
      rangeEndLimit && rangeEndLimit.getTime() < now.getTime()
        ? new Date(rangeEndLimit)
        : new Date(now);
    const lastAttendanceSyncAt = this.extractAttendanceLastSyncAt(device);
    const cursor =
      lastAttendanceSyncAt && lastAttendanceSyncAt <= now
        ? lastAttendanceSyncAt
        : null;
    if (cursor && cursor >= endAt) return null;
    // A reader can expose an event after the next poll has already started.
    // Source-key deduplication makes the overlapping window safe to replay.
    let startAt = new Date(
      (cursor ?? endAt).getTime() - this.automaticSyncLookbackMinutes * 60_000,
    );

    if (rangeStartLimit && startAt.getTime() < rangeStartLimit.getTime()) {
      startAt = new Date(rangeStartLimit);
    }

    if (endAt.getTime() <= startAt.getTime()) {
      return null;
    }

    return {
      startTime: this.formatDateForDevice(startAt, selectedTimezone),
      endTime: this.formatDateForDevice(endAt, selectedTimezone),
    };
  }

  private extractAttendanceLastSyncAt(device: AttendanceDevice): Date | null {
    const metadata = toObject(device.metadata);
    const hikvision = toObject(metadata.hikvision);
    const attendance = toObject(hikvision.attendance);

    return toNullableDate(attendance.last_sync_at) ?? null;
  }

  private formatDateForDevice(date: Date, timezone: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    }).formatToParts(date);

    const year = parts.find((part) => part.type === 'year')?.value ?? '1970';
    const month = parts.find((part) => part.type === 'month')?.value ?? '01';
    const day = parts.find((part) => part.type === 'day')?.value ?? '01';
    const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
    const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
    const second = parts.find((part) => part.type === 'second')?.value ?? '00';
    const datePart = `${year}-${month}-${day}`;
    const offset =
      parts.find((part) => part.type === 'timeZoneName')?.value.slice(3) ||
      '+00:00';

    return `${datePart}T${hour}:${minute}:${second}${offset}`;
  }

  private mapAttendanceLog(item: HikvisionAttendanceLog) {
    return {
      id: item.id,
      company_id: item.companyId,
      branch_id: item.branchId,
      device_id: item.deviceId,
      employee_id: item.employeeId,
      is_employee_mapped: item.isEmployeeMapped,
      employee_no: item.employeeNo,
      employee_name: item.employeeName,
      card_no: item.cardNo,
      event_time: item.eventTime,
      major: item.major,
      minor: item.minor,
      event_type: item.eventType,
      attendance_status: item.attendanceStatus,
      verify_mode: item.verifyMode,
      door_no: item.doorNo,
      card_reader_no: item.cardReaderNo,
      card_reader_kind: item.cardReaderKind,
      serial_no: item.serialNo,
      device_time: item.deviceTime,
      device_no: item.deviceNo,
      remote_host_addr: item.remoteHostAddr,
      net_user: item.netUser,
      user_type: item.userType,
      status_value: item.statusValue,
      event_key: item.eventKey,
      processing_status: item.processingStatus,
      processing_attempts: item.processingAttempts,
      processed_at: item.processedAt,
      last_processing_error: item.lastProcessingError,
      raw_payload: item.rawPayload,
      created_at: item.createdAt,
      updated_at: item.updatedAt,
    };
  }

  private mapSyncHistory(item: HikvisionSyncLog) {
    const metadata = toObject(item.metadata);

    return {
      id: item.id,
      company_id: item.companyId,
      device_id: item.deviceId,
      sync_type: item.syncType,
      direction: item.direction,
      status: item.status,
      started_at: item.startedAt,
      completed_at: item.completedAt,
      records_received: item.recordsReceived,
      records_processed: item.recordsProcessed,
      records_created: item.recordsCreated,
      records_updated: item.recordsUpdated,
      valid_punch_records: toNullableNumber(metadata.validPunchRecords) ?? 0,
      skipped_system_events:
        toNullableNumber(metadata.skippedSystemEvents) ?? 0,
      records_failed: item.recordsFailed,
      records_skipped: toNullableNumber(metadata.recordsSkipped) ?? 0,
      duplicates_skipped: toNullableNumber(metadata.duplicatesSkipped) ?? 0,
      unmapped_employees: toNullableNumber(metadata.unmappedEmployees) ?? 0,
      total_matches: toNullableNumber(metadata.totalMatches) ?? 0,
      pages_processed: toNullableNumber(metadata.pagesProcessed) ?? 0,
      start_time: toNullableString(metadata.startTime),
      end_time: toNullableString(metadata.endTime),
      trigger: toNullableString(metadata.trigger),
      error_message: item.errorMessage,
      metadata: item.metadata,
      created_at: item.createdAt,
    };
  }

  private mapAttendanceSyncJob(item: HikvisionAttendanceSyncJob) {
    const metadata = toObject(item.metadata);

    return {
      id: item.id,
      company_id: item.companyId,
      device_id: item.deviceId,
      queue_job_id: item.queueJobId,
      status: item.status.toLowerCase(),
      result_status: item.resultStatus ? item.resultStatus.toLowerCase() : null,
      sync_start_time: item.syncStartTime,
      sync_end_time: item.syncEndTime,
      started_at: item.startedAt,
      completed_at: item.completedAt,
      total_records_pulled: item.totalRecordsPulled,
      total_records_saved: item.totalRecordsSaved,
      valid_punch_records: toNullableNumber(metadata.validPunchRecords) ?? 0,
      skipped_system_events:
        toNullableNumber(metadata.skippedSystemEvents) ?? 0,
      duplicates_skipped: toNullableNumber(metadata.duplicatesSkipped) ?? 0,
      unmapped_employees: toNullableNumber(metadata.unmappedEmployees) ?? 0,
      error_message: item.errorMessage,
      employee_no: toNullableString(metadata.employeeNo),
      max_results: toNullableNumber(metadata.maxResults),
      metadata: item.metadata,
      created_at: item.createdAt,
      updated_at: item.updatedAt,
    };
  }

  private ensureIsoRange(startTime: string, endTime: string) {
    const start = new Date(startTime);
    const end = new Date(endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new BadRequestException(
        'startTime/endTime must be valid ISO date-time values',
      );
    }

    if (end.getTime() <= start.getTime()) {
      throw new BadRequestException('endTime must be greater than startTime');
    }
  }

  private toDateOnly(value: string): string {
    const normalized = String(value ?? '').trim();
    const match = normalized.match(/^(\d{4}-\d{2}-\d{2})T/);
    if (match) {
      return match[1];
    }

    return this.parseDateOrFail(value, 'attendance sync date')
      .toISOString()
      .slice(0, 10);
  }

  private buildDayRange(
    date: string,
    timezone: string,
  ): { startTime: string; endTime: string } {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException('date must be in YYYY-MM-DD format');
    }

    const offset = this.resolveOffsetForDate(timezone, date);
    return {
      startTime: `${date}T00:00:00${offset}`,
      endTime: `${date}T23:59:59${offset}`,
    };
  }

  private resolveOffsetForDate(timezone: string, date: string): string {
    const probe = new Date(`${date}T12:00:00Z`);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
      hour: '2-digit',
    }).formatToParts(probe);
    const zonePart =
      parts.find((part) => part.type === 'timeZoneName')?.value || 'GMT+00:00';
    const normalized = zonePart.replace('GMT', '').trim() || '+00:00';
    const match = normalized.match(/^([+-])(\d{1,2})(?::?(\d{2}))?$/);
    if (!match) {
      return '+00:00';
    }

    const sign = match[1];
    const hours = match[2].padStart(2, '0');
    const minutes = (match[3] || '00').padStart(2, '0');
    return `${sign}${hours}:${minutes}`;
  }

  private ensureValidTimeZone(timezone: string) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(
        new Date(),
      );
    } catch {
      throw new BadRequestException('Invalid timezone value');
    }
  }

  private ensureEmployeeNo(value: unknown): string {
    const text = toDisplayString(value).trim();
    if (!text) {
      return '';
    }
    return text;
  }

  private parseDateOrFail(value: unknown, fieldName: string): Date {
    const parsed = toNullableDate(value);
    if (!parsed) {
      throw new BadRequestException(`Invalid or missing ${fieldName} value`);
    }
    return parsed;
  }

  private parseOptionalDateOrFail(
    value: unknown,
    fieldName: string,
  ): Date | null {
    if (
      value === null ||
      value === undefined ||
      toDisplayString(value).trim() === ''
    ) {
      return null;
    }

    return this.parseDateOrFail(value, fieldName);
  }

  private ensurePositiveInteger(value: unknown, fieldName: string): number {
    const num = Number(value);
    if (!Number.isInteger(num) || num < 1) {
      throw new BadRequestException(`${fieldName} must be a positive integer`);
    }
    return num;
  }

  private ensureNonNegativeInteger(value: unknown, fieldName: string): number {
    const num = Number(value);
    if (!Number.isInteger(num) || num < 0) {
      throw new BadRequestException(
        `${fieldName} must be a non-negative integer`,
      );
    }
    return num;
  }

  private toObjectArray(value: unknown): Record<string, unknown>[] {
    if (Array.isArray(value)) {
      return value.map((item) => toObject(item));
    }

    if (value && typeof value === 'object') {
      return [toObject(value)];
    }

    return [];
  }

  private findFirstNumericDeep(
    source: Record<string, unknown>,
    candidateKeys: string[],
  ): number | null {
    const targetKeys = new Set(candidateKeys.map((key) => key.toLowerCase()));
    const queue: unknown[] = [source];

    while (queue.length > 0) {
      const node = queue.shift();
      if (Array.isArray(node)) {
        queue.push(...(node as unknown[]));
        continue;
      }

      if (!node || typeof node !== 'object') {
        continue;
      }

      const record = node as Record<string, unknown>;
      for (const [key, value] of Object.entries(record)) {
        if (targetKeys.has(key.toLowerCase())) {
          const num = toNullableNumber(value);
          if (num !== null) {
            return num;
          }
        }
      }
      queue.push(...Object.values(record));
    }

    return null;
  }

  private buildAttendanceSyncJobKey(
    companyId: number,
    deviceId: number,
  ): string {
    return `attendance-sync:${companyId}:${deviceId}`;
  }

  private buildAttendanceSyncQueueJobId(
    companyId: number,
    deviceId: number,
    syncJobId: number,
    createdAt: Date,
  ): string {
    return `attendance-sync-${companyId}-${deviceId}-${syncJobId}-${createdAt.getTime()}`;
  }

  private async findActiveAttendanceSyncJob(
    companyId: number,
    deviceId: number,
  ) {
    const job = await this.attendanceSyncJobRepository.findOne({
      where: {
        companyId,
        deviceId,
        activeJobKey: this.buildAttendanceSyncJobKey(companyId, deviceId),
      },
      order: { createdAt: 'DESC' },
    });
    if (!job) {
      return null;
    }

    const reconciled = await this.reconcileAttendanceSyncJobState(job);
    return reconciled.activeJobKey ? reconciled : null;
  }

  private async failAttendanceSyncJob(syncJobId: number, errorMessage: string) {
    await this.attendanceSyncJobRepository.save({
      id: syncJobId,
      activeJobKey: null,
      status: HikvisionAttendanceSyncJobStatusEnum.FAILED,
      completedAt: new Date(),
      errorMessage,
    });
  }

  private async reconcileAttendanceSyncJobState(
    syncJob: HikvisionAttendanceSyncJob,
  ): Promise<HikvisionAttendanceSyncJob> {
    const isPotentiallyActive =
      !!syncJob.activeJobKey ||
      syncJob.status === HikvisionAttendanceSyncJobStatusEnum.PENDING ||
      syncJob.status === HikvisionAttendanceSyncJobStatusEnum.RUNNING;

    if (!isPotentiallyActive) {
      return syncJob;
    }

    if (toObject(syncJob.metadata).transport === 'local') return syncJob;

    if (!syncJob.queueJobId) {
      if (Date.now() - syncJob.createdAt?.getTime() < 30_000) return syncJob;
      return this.releaseStaleAttendanceSyncJob(
        syncJob,
        'Attendance sync job had no queue reference and was released as stale',
      );
    }

    const queueJob = await this.hikvisionSyncQueue.getJob(syncJob.queueJobId);
    if (!queueJob) {
      return this.releaseStaleAttendanceSyncJob(
        syncJob,
        `Attendance sync queue job ${syncJob.queueJobId} was not found and the stale DB lock was released`,
      );
    }

    if (!this.doesQueueJobMatchAttendanceSyncRecord(syncJob, queueJob.data)) {
      return this.releaseStaleAttendanceSyncJob(
        syncJob,
        `Attendance sync queue job ${syncJob.queueJobId} pointed to different job data and the stale DB lock was released`,
      );
    }

    const queueState = await queueJob.getState();
    const queueStateText = String(queueState);
    if (
      queueStateText === 'waiting' ||
      queueStateText === 'active' ||
      queueStateText === 'delayed' ||
      queueStateText === 'paused' ||
      queueStateText === 'prioritized' ||
      queueStateText === 'waiting-children'
    ) {
      return syncJob;
    }

    if (queueStateText === 'completed') {
      const result = toObject(queueJob.returnvalue);
      const updated = await this.attendanceSyncJobRepository.save({
        id: syncJob.id,
        activeJobKey: null,
        status: HikvisionAttendanceSyncJobStatusEnum.COMPLETED,
        resultStatus: toNullableString(result.result_status ?? result.status),
        startedAt: queueJob.processedOn
          ? new Date(queueJob.processedOn)
          : syncJob.startedAt,
        completedAt: queueJob.finishedOn
          ? new Date(queueJob.finishedOn)
          : (syncJob.completedAt ?? new Date()),
        totalRecordsPulled:
          toNullableNumber(result.total_records_pulled) ??
          syncJob.totalRecordsPulled,
        totalRecordsSaved:
          toNullableNumber(result.total_records_saved) ??
          syncJob.totalRecordsSaved,
        errorMessage: null,
      });
      return updated;
    }

    if (queueStateText === 'failed') {
      const updated = await this.attendanceSyncJobRepository.save({
        id: syncJob.id,
        activeJobKey: null,
        status: HikvisionAttendanceSyncJobStatusEnum.FAILED,
        startedAt: queueJob.processedOn
          ? new Date(queueJob.processedOn)
          : syncJob.startedAt,
        completedAt: queueJob.finishedOn
          ? new Date(queueJob.finishedOn)
          : (syncJob.completedAt ?? new Date()),
        errorMessage:
          queueJob.failedReason ||
          syncJob.errorMessage ||
          'Attendance sync queue job failed',
      });
      return updated;
    }

    return syncJob;
  }

  private doesQueueJobMatchAttendanceSyncRecord(
    syncJob: HikvisionAttendanceSyncJob,
    queueData: HikvisionSyncJobData,
  ): boolean {
    const metadata = toObject(syncJob.metadata);
    const metadataEmployeeNo = toNullableString(metadata.employeeNo) ?? null;
    const queueEmployeeNo = queueData.attendanceEmployeeNo?.trim() || null;

    return (
      queueData.companyId === syncJob.companyId &&
      queueData.deviceId === syncJob.deviceId &&
      queueData.attendanceSyncJobId === syncJob.id &&
      queueData.attendanceStartTime === syncJob.syncStartTime &&
      queueData.attendanceEndTime === syncJob.syncEndTime &&
      (queueData.attendanceMaxResults ?? null) ===
        (toNullableNumber(metadata.maxResults) ?? null) &&
      queueEmployeeNo === metadataEmployeeNo
    );
  }

  private async releaseStaleAttendanceSyncJob(
    syncJob: HikvisionAttendanceSyncJob,
    reason: string,
  ): Promise<HikvisionAttendanceSyncJob> {
    this.logger.warn(reason);
    return this.attendanceSyncJobRepository.save({
      id: syncJob.id,
      activeJobKey: null,
      status: HikvisionAttendanceSyncJobStatusEnum.FAILED,
      completedAt: syncJob.completedAt ?? new Date(),
      errorMessage: reason,
    });
  }
}
