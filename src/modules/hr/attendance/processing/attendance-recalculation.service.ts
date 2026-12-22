import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { SortDirection } from '../../../../common/dto/pagination.dto';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { buildPaginationMeta } from '../../shared/hr.utils';
import { formatEmployeeDisplayName } from '../../employees/employee-name.util';
import { AttendanceDevice } from '../../../access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../../../access-control/attendance-devices/enums/attendance-device-status.enum';
import { AttendanceDeviceSyncModeEnum } from '../../../access-control/attendance-devices/enums/attendance-device-sync-mode.enum';
import { EmployeeDeviceAssignment } from '../../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { AttendanceRecalculationJob } from './entities/attendance-recalculation-job.entity';
import { AttendanceProcessingJobStatusEnum } from './enums/attendance-processing-job-status.enum';
import { QueryAttendanceProcessingJobsDto } from './dtos/query-attendance-processing-jobs.dto';
import {
  AttendanceRefreshExecutionModeEnum,
  AttendanceRefreshExecutionEnum,
  AttendanceRefreshProcessingSourceEnum,
  AttendanceRefreshModeEnum,
  RefreshAttendanceDailySummariesDto,
} from './dtos/refresh-attendance-daily-summaries.dto';
import { AttendanceProcessingService } from './attendance-processing.service';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { normalizeDateInput } from '../../shared/hr.utils';
import { HikvisionAttendanceSyncService } from '../../../hikvision/hikvision-attendance-sync.service';

enum AttendanceRefreshRunModeEnum {
  SUMMARIES_ONLY = 'summaries_only',
  DATABASE_ONLY = 'database_only',
  FETCH_AND_PROCESS = 'fetch_and_process',
}

type NormalizedAttendanceRefreshRequest = {
  startDate: string;
  endDate: string;
  employeeId?: number;
  deviceId?: number;
  executionMode: AttendanceRefreshExecutionModeEnum;
  runMode: AttendanceRefreshRunModeEnum;
};

type AttendanceFetchTarget = {
  device: AttendanceDevice;
  employeeNos: string[] | null;
};

const MAX_AUTOMATIC_JOB_ATTEMPTS = 5;
const RETRY_DELAY_MS = 5 * 60_000;
const LEGACY_WORKER_GRACE_MS = 30 * 60_000;

@Injectable()
export class AttendanceRecalculationService {
  private readonly logger = new Logger(AttendanceRecalculationService.name);

  constructor(
    @InjectRepository(AttendanceRecalculationJob)
    private readonly jobRepository: Repository<AttendanceRecalculationJob>,
    @InjectRepository(AttendanceDevice)
    private readonly attendanceDeviceRepository: Repository<AttendanceDevice>,
    @InjectRepository(EmployeeDeviceAssignment)
    private readonly employeeDeviceAssignmentRepository: Repository<EmployeeDeviceAssignment>,
    private readonly moduleRef: ModuleRef,
    private readonly attendanceProcessingService: AttendanceProcessingService,
    private readonly attendanceDailySummaryService: AttendanceDailySummaryService,
    private readonly advisoryLocks: PostgresAdvisoryLockService,
  ) {}

  async deletePreviousDaySuccessfulJobs(
    companyId: number,
    scheduledDate?: string,
  ): Promise<number> {
    // The columns are timestamps without time zone, stored in the database
    // session's time zone. Convert Dar es Salaam midnight to that same zone.
    const cutoff = scheduledDate
      ? `((CAST(:scheduledDate AS date)::timestamp AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE current_setting('TimeZone'))`
      : `((date_trunc('day', now() AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE current_setting('TimeZone'))`;
    const result = await this.jobRepository
      .createQueryBuilder()
      .delete()
      .from(AttendanceRecalculationJob)
      .where('status = :status', {
        status: AttendanceProcessingJobStatusEnum.SUCCESS,
      })
      .andWhere('company_id = :companyId', { companyId })
      .andWhere(
        `created_at < ${cutoff}`,
        scheduledDate ? { scheduledDate } : {},
      )
      .andWhere(`processed_at < ${cutoff}`)
      .execute();
    return result.affected ?? 0;
  }

  async refreshSummaries(
    companyId: number,
    requestedByCompanyUserId: number | null,
    dto: RefreshAttendanceDailySummariesDto,
  ) {
    const request = this.normalizeRefreshRequest(dto);

    if (
      request.executionMode === AttendanceRefreshExecutionModeEnum.BACKGROUND
    ) {
      let job = await this.createJob({
        companyId,
        employeeId: request.employeeId ?? null,
        dateFrom: request.startDate,
        dateTo: request.endDate,
        requestedByCompanyUserId,
        metadata: {
          refresh_mode: request.runMode,
          device_id: request.deviceId ?? null,
          processing_source:
            request.runMode === AttendanceRefreshRunModeEnum.FETCH_AND_PROCESS
              ? AttendanceRefreshProcessingSourceEnum.FETCH_AND_PROCESS
              : request.runMode === AttendanceRefreshRunModeEnum.DATABASE_ONLY
                ? AttendanceRefreshProcessingSourceEnum.DATABASE_ONLY
                : null,
          legacy_mode: dto.mode ?? null,
        },
      });

      void this.executeQueuedJobInBackground(job.id);

      const refreshedJob = await this.jobRepository.findOne({
        where: { id: job.id },
      });
      if (refreshedJob) {
        job = refreshedJob;
      }

      return {
        job,
        executionResult: null,
      };
    }

    return {
      job: null,
      executionResult: await this.executeRefreshMode({
        companyId,
        startDate: request.startDate,
        endDate: request.endDate,
        employeeId: request.employeeId,
        deviceId: request.deviceId,
        mode: request.runMode,
        requestedByCompanyUserId,
      }),
    };
  }

  async executeJob(jobId: number) {
    const execution = await this.advisoryLocks.runWithLock(
      `attendance:recalculation:${jobId}`,
      () => this.executeClaimedJob(jobId),
    );
    if (!execution.acquired) {
      throw new BadRequestException('Recalculation job is already processing');
    }
    return execution.result!;
  }

  private async executeClaimedJob(jobId: number) {
    const previous = await this.jobRepository.findOne({ where: { id: jobId } });
    if (!previous) throw new BadRequestException('Recalculation job not found');
    if (previous.status === AttendanceProcessingJobStatusEnum.PROCESSING) {
      if (
        !previous.lockManaged &&
        previous.updatedAt.getTime() > Date.now() - LEGACY_WORKER_GRACE_MS
      ) {
        throw new BadRequestException(
          'Recalculation job is already processing',
        );
      }
      if (previous.attempts >= MAX_AUTOMATIC_JOB_ATTEMPTS) {
        const status = AttendanceProcessingJobStatusEnum.FAILED;
        const error =
          'The worker stopped before completing the final automatic attempt.';
        await this.jobRepository.update(
          { id: jobId, attempts: previous.attempts, status: previous.status },
          { status, lastError: error, processedAt: new Date() },
        );
        return { jobId, status, error };
      }
    } else if (
      previous.status !== AttendanceProcessingJobStatusEnum.PENDING &&
      previous.status !== AttendanceProcessingJobStatusEnum.FAILED
    ) {
      throw new BadRequestException(
        `Recalculation job cannot be executed from status ${previous.status}`,
      );
    }

    const claimResult = await this.jobRepository
      .createQueryBuilder()
      .update(AttendanceRecalculationJob)
      .set({
        status: AttendanceProcessingJobStatusEnum.PROCESSING,
        lastError: null,
        lockManaged: true,
        attempts: () => 'attempts + 1',
      })
      .where('id = :jobId', { jobId })
      .andWhere('status = :previousStatus AND attempts = :previousAttempts', {
        previousStatus: previous.status,
        previousAttempts: previous.attempts,
      })
      .execute();

    if (!claimResult.affected) {
      throw new BadRequestException('Recalculation job is already processing');
    }

    const job = previous;
    const owner = {
      id: jobId,
      attempts: previous.attempts + 1,
      status: AttendanceProcessingJobStatusEnum.PROCESSING,
    };
    let result: Awaited<
      ReturnType<AttendanceRecalculationService['executeRefreshMode']>
    >;
    let mode: AttendanceRefreshRunModeEnum;

    try {
      mode = this.resolveRefreshMode(job);
      const linkedEmployeeNo = job.metadata?.linked_employee_no;
      if (typeof linkedEmployeeNo === 'string' && job.employeeId) {
        await this.attendanceProcessingService.attachPunches(
          job.companyId,
          this.resolveMetadataDeviceId(job)!,
          linkedEmployeeNo,
        );
        // The punches now have their owner, so the days only need new results.
        mode = AttendanceRefreshRunModeEnum.SUMMARIES_ONLY;
      }
      if (job.metadata?.rebuild_summaries === false) {
        result = { employeeCount: 0, daysComputed: 0, summariesUpserted: 0 };
      } else {
        const rawLogIds = job.metadata?.raw_log_ids;
        result = await this.executeRefreshMode({
          companyId: job.companyId,
          startDate: job.dateFrom,
          endDate: job.dateTo,
          employeeId: job.employeeId ?? undefined,
          deviceId: this.resolveMetadataDeviceId(job),
          mode,
          requestedByCompanyUserId: job.requestedByCompanyUserId ?? null,
          rawLogIds: Array.isArray(rawLogIds)
            ? rawLogIds.filter(
                (id): id is number =>
                  typeof id === 'number' && Number.isSafeInteger(id) && id > 0,
              )
            : undefined,
        });
      }
      if (
        'status' in result &&
        (result.status === 'PARTIAL' || result.status === 'FAILED')
      ) {
        throw new Error(
          ('errorMessage' in result && result.errorMessage) ||
            `Attendance refresh returned ${result.status.toLowerCase()} results.`,
        );
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Recalculation failed';
      const status = AttendanceProcessingJobStatusEnum.FAILED;
      const saved = await this.jobRepository.update(owner, {
        status,
        lastError: message,
        processedAt: new Date(),
      });
      if (!saved.affected)
        throw new BadRequestException(
          'Recalculation job is already processing',
        );
      this.logger.warn(`Recalculation job ${job.id} failed: ${message}`);

      return {
        jobId: job.id,
        status,
        error: message,
      };
    }
    const status = AttendanceProcessingJobStatusEnum.SUCCESS;
    const saved = await this.jobRepository.update(owner, {
      status,
      processedAt: new Date(),
      metadata: { ...(job.metadata ?? {}), refresh_mode: mode, result },
    });
    if (!saved.affected)
      throw new BadRequestException('Recalculation job is already processing');
    return { jobId, status, result };
  }

  async processPendingJobs(
    limit = 20,
    scope?: { companyId: number; employeeIds: number[] | null },
  ) {
    const allowedEmployees = {
      ...(scope && { companyId: scope.companyId }),
      ...(scope?.employeeIds && { employeeId: In(scope.employeeIds) }),
    };
    const jobs = await this.jobRepository.find({
      where: [
        {
          ...allowedEmployees,
          status: AttendanceProcessingJobStatusEnum.PENDING,
        },
        {
          ...allowedEmployees,
          status: AttendanceProcessingJobStatusEnum.FAILED,
          attempts: LessThan(MAX_AUTOMATIC_JOB_ATTEMPTS),
          processedAt: LessThan(new Date(Date.now() - RETRY_DELAY_MS)),
        },
        {
          ...allowedEmployees,
          status: AttendanceProcessingJobStatusEnum.PROCESSING,
          lockManaged: true,
        },
        {
          ...allowedEmployees,
          status: AttendanceProcessingJobStatusEnum.PROCESSING,
          lockManaged: false,
          updatedAt: LessThan(new Date(Date.now() - LEGACY_WORKER_GRACE_MS)),
        },
      ],
      order: { updatedAt: 'ASC', id: 'ASC' },
      take: limit * 2,
    });

    const results = [] as unknown[];
    for (const job of jobs) {
      if (results.length >= limit) break;
      try {
        results.push(await this.executeJob(job.id));
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
      }
    }

    return {
      requested: limit,
      processed: results.length,
      results,
    };
  }

  /** Gives a newly linked person their past punches, then their daily results. */
  async attachDevicePerson(input: {
    companyId: number;
    employeeId: number;
    deviceId: number;
    employeeNo: string;
    dateFrom: string;
    dateTo: string;
    rebuildSummaries: boolean;
    requestedByCompanyUserId: number | null;
  }) {
    const job = await this.createJob({
      companyId: input.companyId,
      employeeId: input.employeeId,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      requestedByCompanyUserId: input.requestedByCompanyUserId,
      reason: 'DEVICE_PERSON_LINKED',
      metadata: {
        refresh_mode: AttendanceRefreshRunModeEnum.DATABASE_ONLY,
        device_id: input.deviceId,
        linked_employee_no: input.employeeNo,
        rebuild_summaries: input.rebuildSummaries,
      },
    });
    void this.executeQueuedJobInBackground(job.id);
    return job;
  }

  private async createJob(input: {
    companyId: number;
    employeeId: number | null;
    dateFrom: string;
    dateTo: string;
    requestedByCompanyUserId: number | null;
    reason?: string | null;
    metadata?: Record<string, unknown>;
  }) {
    return this.jobRepository.save(
      this.jobRepository.create({
        companyId: input.companyId,
        employeeId: input.employeeId,
        dateFrom: input.dateFrom,
        dateTo: input.dateTo,
        reason: input.reason ?? null,
        status: AttendanceProcessingJobStatusEnum.PENDING,
        attempts: 0,
        requestedByCompanyUserId: input.requestedByCompanyUserId,
        metadata: input.metadata ?? null,
      }),
    );
  }

  async processDeviceLogs(input: {
    companyId: number;
    employeeId?: number | null;
    dateFrom: string;
    dateTo: string;
    deviceId?: number;
    rawLogIds: number[];
    requestedByCompanyUserId?: number | null;
    metadata?: Record<string, unknown>;
  }) {
    const job = await this.createJob({
      ...input,
      employeeId: input.employeeId ?? null,
      requestedByCompanyUserId: input.requestedByCompanyUserId ?? null,
      reason: input.deviceId
        ? `Hikvision attendance sync for device ${input.deviceId}`
        : 'Attendance device log recovery',
      metadata: {
        ...input.metadata,
        device_id: input.deviceId,
        raw_log_ids: input.rawLogIds,
      },
    });
    return this.executeJob(job.id);
  }

  private resolveRefreshMode(
    job: AttendanceRecalculationJob,
  ): AttendanceRefreshRunModeEnum {
    const metadata = job.metadata ?? {};
    const mode =
      metadata.refresh_mode ??
      metadata.processing_source ??
      metadata.mode ??
      AttendanceRefreshModeEnum.FROM_RAW_LOGS;

    if (mode === AttendanceRefreshRunModeEnum.FETCH_AND_PROCESS) {
      return AttendanceRefreshRunModeEnum.FETCH_AND_PROCESS;
    }
    if (mode === AttendanceRefreshModeEnum.SUMMARIES_ONLY) {
      return AttendanceRefreshRunModeEnum.SUMMARIES_ONLY;
    }

    return AttendanceRefreshRunModeEnum.DATABASE_ONLY;
  }

  private async executeRefreshMode(input: {
    companyId: number;
    startDate: string;
    endDate: string;
    mode: AttendanceRefreshRunModeEnum;
    employeeId?: number;
    deviceId?: number;
    requestedByCompanyUserId?: number | null;
    rawLogIds?: number[];
  }) {
    if (input.mode === AttendanceRefreshRunModeEnum.SUMMARIES_ONLY) {
      return this.attendanceDailySummaryService.rebuildSummariesForRange({
        companyId: input.companyId,
        startDate: input.startDate,
        endDate: input.endDate,
        employeeId: input.employeeId,
        deviceId: input.deviceId,
      });
    }

    if (input.mode === AttendanceRefreshRunModeEnum.FETCH_AND_PROCESS) {
      return this.fetchAttendanceAndProcess(input);
    }

    const range = {
      start_date: input.startDate,
      end_date: input.endDate,
      employee_id: input.employeeId,
      device_id: input.deviceId,
      rebuild_summaries: true,
    };
    return input.rawLogIds
      ? this.attendanceProcessingService.processRange(
          input.companyId,
          range,
          input.rawLogIds,
        )
      : this.attendanceProcessingService.processRange(input.companyId, range);
  }

  private async fetchAttendanceAndProcess(input: {
    companyId: number;
    startDate: string;
    endDate: string;
    employeeId?: number;
    deviceId?: number;
    requestedByCompanyUserId?: number | null;
  }) {
    const fetchResult = await this.fetchAttendanceFromDevices(input);
    const processingResult =
      await this.attendanceProcessingService.processRange(input.companyId, {
        start_date: input.startDate,
        end_date: input.endDate,
        employee_id: input.employeeId,
        device_id: input.deviceId,
        rebuild_summaries: true,
      });

    return {
      companyId: input.companyId,
      startDate: input.startDate,
      endDate: input.endDate,
      employeeId: input.employeeId ?? null,
      deviceId: input.deviceId ?? null,
      processingSource: AttendanceRefreshProcessingSourceEnum.FETCH_AND_PROCESS,
      fetch: fetchResult,
      process: processingResult,
      errorMessage: fetchResult.errorMessage,
      status: this.combineRefreshStatuses(
        fetchResult.status,
        processingResult.status,
      ),
    };
  }

  private async executeQueuedJobInBackground(jobId: number): Promise<void> {
    try {
      await this.executeJob(jobId);
    } catch (error) {
      this.logger.warn(
        `Queued recalculation job ${jobId} failed during immediate background start: ${(error as Error).message}`,
      );
    }
  }

  async findJobs(
    companyId: number,
    query: QueryAttendanceProcessingJobsDto,
    employeeIds: number[] | null = null,
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder = SortDirection.DESC,
      status,
      employee_id,
      from_date,
      to_date,
    } = query;

    const qb = this.jobRepository
      .createQueryBuilder('job')
      .leftJoin('job.company', 'company')
      .addSelect(['company.id', 'company.name'])
      .leftJoin('job.employee', 'employee')
      .addSelect([
        'employee.id',
        'employee.first_name',
        'employee.middle_name',
        'employee.last_name',
        'employee.preferred_name',
      ])
      .where('job.company_id = :companyId', { companyId });

    if (employeeIds)
      qb.andWhere('job.employee_id IN (:...scopedEmployeeIds)', {
        scopedEmployeeIds: employeeIds.length ? employeeIds : [0],
      });

    if (status) qb.andWhere('job.status = :status', { status });
    if (employee_id)
      qb.andWhere('job.employee_id = :employeeId', { employeeId: employee_id });
    if (from_date)
      qb.andWhere('job.date_from >= :fromDate', { fromDate: from_date });
    if (to_date) qb.andWhere('job.date_to <= :toDate', { toDate: to_date });

    const sortableColumns = new Set([
      'created_at',
      'updated_at',
      'processed_at',
    ]);
    const columnPropertyMap: Record<string, string> = {
      created_at: 'createdAt',
      updated_at: 'updatedAt',
      processed_at: 'processedAt',
    };
    const safeSortBy = sortableColumns.has(sortBy) ? sortBy : 'created_at';
    const safeSortProperty = columnPropertyMap[safeSortBy] ?? safeSortBy;
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    const [rows, total] = await qb
      .orderBy(`job.${safeSortProperty}`, direction)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: rows.map(({ company, employee, ...row }) => ({
        ...row,
        companyName: company.name,
        employeeName: employee
          ? formatEmployeeDisplayName(employee)
          : 'All employees',
      })),
      meta: buildPaginationMeta(total, rows.length, limit, page),
    };
  }

  private normalizeDate(value: string, field: string): string {
    try {
      return normalizeDateInput(value, field);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  private normalizeRefreshRequest(
    dto: RefreshAttendanceDailySummariesDto,
  ): NormalizedAttendanceRefreshRequest {
    const startDate = this.normalizeDate(dto.start_date, 'start_date');
    const endDate = this.normalizeDate(dto.end_date, 'end_date');
    if (endDate < startDate) {
      throw new BadRequestException('end_date cannot be before start_date');
    }

    const executionMode =
      dto.execution_mode ??
      (dto.execution === AttendanceRefreshExecutionEnum.SYNC
        ? AttendanceRefreshExecutionModeEnum.IMMEDIATE
        : dto.execution === AttendanceRefreshExecutionEnum.ASYNC
          ? AttendanceRefreshExecutionModeEnum.BACKGROUND
          : AttendanceRefreshExecutionModeEnum.BACKGROUND);
    const legacyMode = dto.mode;
    const processingSource =
      dto.processing_source ??
      AttendanceRefreshProcessingSourceEnum.DATABASE_ONLY;

    let runMode = AttendanceRefreshRunModeEnum.DATABASE_ONLY;
    if (legacyMode === AttendanceRefreshModeEnum.SUMMARIES_ONLY) {
      runMode = AttendanceRefreshRunModeEnum.SUMMARIES_ONLY;
    } else if (
      processingSource ===
      AttendanceRefreshProcessingSourceEnum.FETCH_AND_PROCESS
    ) {
      runMode = AttendanceRefreshRunModeEnum.FETCH_AND_PROCESS;
    }

    return {
      startDate,
      endDate,
      employeeId: dto.employee_id,
      deviceId: dto.device_id,
      executionMode,
      runMode,
    };
  }

  private resolveMetadataDeviceId(
    job: AttendanceRecalculationJob,
  ): number | undefined {
    const metadata = job.metadata ?? {};
    const value = metadata.device_id ?? metadata.deviceId;
    const deviceId = Number(value);
    return Number.isInteger(deviceId) && deviceId > 0 ? deviceId : undefined;
  }

  private async fetchAttendanceFromDevices(input: {
    companyId: number;
    startDate: string;
    endDate: string;
    employeeId?: number;
    deviceId?: number;
    requestedByCompanyUserId?: number | null;
  }) {
    const syncService = this.getHikvisionAttendanceSyncService();
    const targets = await this.resolveFetchTargets(
      input.companyId,
      input.employeeId,
      input.deviceId,
    );

    const skippedMessages: string[] = [];
    if (!targets.length && input.employeeId && input.deviceId) {
      skippedMessages.push(
        `Employee ${input.employeeId} has no active Hikvision device assignment for device ${input.deviceId}.`,
      );
    } else if (!targets.length && input.employeeId) {
      skippedMessages.push(
        `Employee ${input.employeeId} has no active Hikvision device assignments to fetch from.`,
      );
    } else if (!targets.length) {
      skippedMessages.push(
        'No active Hikvision devices were available to fetch from.',
      );
    }

    const devices: Array<Record<string, unknown>> = [];
    const totals = {
      recordsReceived: 0,
      recordsCreated: 0,
      recordsUpdated: 0,
      duplicatesSkipped: 0,
      unmappedEmployees: 0,
      recordsFailed: 0,
      validPunchRecords: 0,
    };
    let devicesSucceeded = 0;
    let devicesFailed = 0;
    let devicesSkipped = 0;

    for (const target of targets) {
      const employeeNos = target.employeeNos?.length
        ? target.employeeNos
        : [null];
      const deviceTotals = {
        recordsReceived: 0,
        recordsCreated: 0,
        recordsUpdated: 0,
        duplicatesSkipped: 0,
        unmappedEmployees: 0,
        recordsFailed: 0,
        validPunchRecords: 0,
      };
      const syncResults: Array<Record<string, unknown>> = [];
      let failureMessage: string | null = null;

      for (const employeeNo of employeeNos) {
        try {
          const result =
            await syncService.syncAttendanceByDateRangeForDeviceTimezone(
              input.companyId,
              target.device.id,
              input.startDate,
              input.endDate,
              employeeNo ?? undefined,
              undefined,
              input.requestedByCompanyUserId ?? null,
              {
                queueAttendanceRecalculation: false,
              },
            );

          deviceTotals.recordsReceived += result.recordsReceived;
          deviceTotals.recordsCreated += result.recordsCreated;
          deviceTotals.recordsUpdated += result.recordsUpdated;
          deviceTotals.duplicatesSkipped += result.duplicatesSkipped;
          deviceTotals.unmappedEmployees += result.unmappedEmployees;
          deviceTotals.recordsFailed += result.recordsFailed;
          deviceTotals.validPunchRecords += result.validPunchRecords;
          if (result.status !== 'SUCCESS') {
            failureMessage ??=
              result.errorMessage ||
              `Device pull returned ${result.status.toLowerCase()} results.`;
          }
          syncResults.push({
            employee_no: employeeNo,
            status: result.status,
            records_received: result.recordsReceived,
            records_created: result.recordsCreated,
            records_updated: result.recordsUpdated,
            duplicates_skipped: result.duplicatesSkipped,
            unmapped_employees: result.unmappedEmployees,
            records_failed: result.recordsFailed,
            error_message: result.errorMessage,
          });
        } catch (error) {
          const message = (error as Error).message;
          failureMessage ??= message;
          this.logger.warn(
            `Attendance fetch skipped failed device ${target.device.id}: ${message}`,
          );
          syncResults.push({
            employee_no: employeeNo,
            status: 'FAILED',
            error_message: message,
          });
        }
      }

      totals.recordsReceived += deviceTotals.recordsReceived;
      totals.recordsCreated += deviceTotals.recordsCreated;
      totals.recordsUpdated += deviceTotals.recordsUpdated;
      totals.duplicatesSkipped += deviceTotals.duplicatesSkipped;
      totals.unmappedEmployees += deviceTotals.unmappedEmployees;
      totals.recordsFailed += deviceTotals.recordsFailed;
      totals.validPunchRecords += deviceTotals.validPunchRecords;

      const deviceStatus = failureMessage
        ? syncResults.some(({ status }) => status !== 'FAILED')
          ? 'PARTIAL'
          : 'FAILED'
        : 'SUCCESS';
      if (deviceStatus !== 'SUCCESS') {
        devicesFailed += 1;
      } else if ((target.employeeNos?.length ?? 0) === 0 && input.employeeId) {
        devicesSkipped += 1;
      } else {
        devicesSucceeded += 1;
      }

      devices.push({
        device_id: target.device.id,
        device_code: target.device.deviceCode,
        employee_nos: target.employeeNos,
        status: deviceStatus,
        message: failureMessage,
        ...this.toSnakeSyncTotals(deviceTotals),
        sync_results: syncResults,
      });
    }

    if (!targets.length) {
      devicesSkipped = skippedMessages.length > 0 ? 1 : 0;
    }

    return {
      requested_device_count: targets.length,
      attempted_device_count: devices.length,
      devices_succeeded: devicesSucceeded,
      devices_failed: devicesFailed,
      devices_skipped: devicesSkipped,
      devices,
      skipped_messages: skippedMessages,
      ...this.toSnakeSyncTotals(totals),
      errorMessage: this.describeFetchFailure(devices),
      status: devices.some(({ status }) => status === 'PARTIAL')
        ? 'PARTIAL'
        : this.resolveFetchStatus(
            targets.length,
            devicesSucceeded,
            devicesFailed,
            devicesSkipped,
          ),
    };
  }

  private describeFetchFailure(devices: Array<Record<string, unknown>>) {
    const failed = devices.find(({ message }) => message);
    return failed
      ? `Device ${String(failed.device_code || failed.device_id)}: ${String(failed.message)}`
      : null;
  }

  private combineRefreshStatuses(
    fetchStatus: string,
    processStatus: string,
  ): 'SUCCESS' | 'PARTIAL' | 'FAILED' {
    if (processStatus === 'FAILED') {
      return 'FAILED';
    }
    if (
      processStatus === 'PARTIAL' ||
      fetchStatus === 'FAILED' ||
      fetchStatus === 'PARTIAL'
    ) {
      return 'PARTIAL';
    }
    return 'SUCCESS';
  }

  private resolveFetchStatus(
    targetCount: number,
    succeeded: number,
    failed: number,
    skipped: number,
  ): 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'SKIPPED' {
    if (targetCount === 0 || (succeeded === 0 && failed === 0 && skipped > 0)) {
      return 'SKIPPED';
    }
    if (failed === 0) {
      return 'SUCCESS';
    }
    if (succeeded > 0) {
      return 'PARTIAL';
    }
    return 'FAILED';
  }

  private toSnakeSyncTotals(input: {
    recordsReceived: number;
    recordsCreated: number;
    recordsUpdated: number;
    duplicatesSkipped: number;
    unmappedEmployees: number;
    recordsFailed: number;
    validPunchRecords: number;
  }) {
    return {
      records_received: input.recordsReceived,
      records_created: input.recordsCreated,
      records_updated: input.recordsUpdated,
      duplicates_skipped: input.duplicatesSkipped,
      unmapped_employees: input.unmappedEmployees,
      records_failed: input.recordsFailed,
      valid_punch_records: input.validPunchRecords,
    };
  }

  private async resolveFetchTargets(
    companyId: number,
    employeeId?: number,
    deviceId?: number,
  ): Promise<AttendanceFetchTarget[]> {
    if (!employeeId) {
      const devices = deviceId
        ? [await this.findEligibleDeviceOrFail(companyId, deviceId)]
        : await this.findEligibleDevices(companyId);
      return devices.map((device) => ({
        device,
        employeeNos: null,
      }));
    }

    const assignments = await this.employeeDeviceAssignmentRepository.find({
      where: {
        companyId,
        employeeId,
        ...(deviceId ? { deviceId } : {}),
      },
      relations: {
        device: true,
      },
    });

    const groupedTargets = new Map<number, AttendanceFetchTarget>();
    for (const assignment of assignments) {
      if (!assignment.deviceId || !assignment.device) {
        continue;
      }
      if (!this.isEligibleHikvisionDevice(assignment.device)) {
        continue;
      }
      const employeeNo = assignment.employeeNo.trim();
      if (!employeeNo) {
        continue;
      }

      const current = groupedTargets.get(assignment.deviceId) ?? {
        device: assignment.device,
        employeeNos: [],
      };
      if (!current.employeeNos!.includes(employeeNo)) {
        current.employeeNos!.push(employeeNo);
      }
      groupedTargets.set(assignment.deviceId, current);
    }

    if (deviceId && groupedTargets.size === 0) {
      await this.findEligibleDeviceOrFail(companyId, deviceId);
    }

    return [...groupedTargets.values()];
  }

  private async findEligibleDevices(companyId: number) {
    return this.attendanceDeviceRepository
      .createQueryBuilder('device')
      .where('device.company_id = :companyId', { companyId })
      .andWhere('device.status = :status', {
        status: AttendanceDeviceStatusEnum.ACTIVE,
      })
      .andWhere('device.sync_mode = :syncMode', {
        syncMode: AttendanceDeviceSyncModeEnum.PULL,
      })
      .andWhere(
        "(LOWER(device.integration_type) = :integrationType OR LOWER(COALESCE(device.vendor_name, '')) LIKE :vendor)",
        {
          integrationType: 'hikvision',
          vendor: '%hikvision%',
        },
      )
      .orderBy('device.id', 'ASC')
      .getMany();
  }

  private async findEligibleDeviceOrFail(companyId: number, deviceId: number) {
    const device = await this.attendanceDeviceRepository.findOne({
      where: { id: deviceId, companyId },
    });
    if (!device) {
      throw new BadRequestException('Hikvision device not found');
    }
    if (!this.isEligibleHikvisionDevice(device)) {
      throw new BadRequestException(
        'Requested device is not an active pull-mode Hikvision attendance device',
      );
    }
    return device;
  }

  private isEligibleHikvisionDevice(
    device: AttendanceDevice | null | undefined,
  ) {
    if (!device) {
      return false;
    }

    const integrationType = device.integrationType?.trim().toLowerCase() ?? '';
    const vendorName = device.vendorName?.trim().toLowerCase() ?? '';

    return (
      device.status === AttendanceDeviceStatusEnum.ACTIVE &&
      device.syncMode === AttendanceDeviceSyncModeEnum.PULL &&
      (integrationType === 'hikvision' || vendorName.includes('hikvision'))
    );
  }

  private getHikvisionAttendanceSyncService() {
    return this.moduleRef.get(HikvisionAttendanceSyncService, {
      strict: false,
    });
  }
}
