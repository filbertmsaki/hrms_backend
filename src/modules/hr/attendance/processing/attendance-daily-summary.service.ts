import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isDeepStrictEqual } from 'node:util';
import {
  Between,
  EntityManager,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { AttendanceProcessingException } from './entities/attendance-processing-exception.entity';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { SortDirection } from '../../../../common/dto/pagination.dto';
import {
  addDaysToDateOnly,
  buildDateOnlyRange,
  buildPaginationMeta,
  DEFAULT_ATTENDANCE_TIMEZONE,
  normalizeDateInput,
  zonedDayBounds,
} from '../../shared/hr.utils';
import { formatEmployeeDisplayName } from '../../employees/employee-name.util';
import { LeaveStatusEnum } from '../../leave/enums/leave-status.enum';
import { LeaveDurationTypeEnum } from '../../leave/enums/leave-duration-type.enum';
import { attendanceLeaveInterval } from '../../leave/utils/attendance-leave-interval';
import { LeaveRequest } from '../../leave/entities/leave-request.entity';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { LeaveBalanceService } from '../../leave/services/leave-balance.service';
import { EmployeeDeviceAssignment } from '../../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { ShiftBreak } from '../shift/shift-breaks/entities/shift-break.entity';
import { AttendanceMobilePunch } from '../mobile-punches/entities/attendance-mobile-punch.entity';
import { AttendancePunchValidationStatusEnum } from '../mobile-punches/enums/attendance-punch-validation-status.enum';
import { TimetableDay } from '../timetable/timetable-days/entities/timetable-day.entity';
import {
  BUSINESS_TRIP_ACTIVITY_TYPE,
  OfficialDutyAssignment,
} from '../../official-duty/entities/official-duty-assignment.entity';
import { findApprovedFullDayDuty } from '../../official-duty/approved-official-duty';
import { AttendanceDailySummaryAdjustment } from './entities/attendance-daily-summary-adjustment.entity';
import { AttendanceDailySummary } from './entities/attendance-daily-summary.entity';
import { EmployeeDailySchedule } from './entities/employee-daily-schedule.type';
import { AttendanceInterval } from '../shift/shifts/shift-working-intervals';
import {
  attendanceIntervalGaps,
  coveredIntervalMinutes,
  subtractAttendanceIntervals,
} from './attendance-intervals';
import { AttendanceProcessedEvent } from './entities/attendance-processed-event.entity';
import { ResolvedAttendanceSchedule } from './entities/resolved-attendance-schedule.type';
import {
  classifyAttendanceStatuses,
  hasArrivalGracePassed,
} from './attendance-status-classifier';
import {
  AttendanceArrivalStatus,
  AttendanceStatus,
  buildStatusDimensionLabels,
} from './enums/attendance-status-dimensions.enum';
import { AttendanceDailyStatusEnum } from './enums/attendance-daily-status.enum';
import { AttendanceDailyRemarkEnum } from './enums/attendance-daily-remark.enum';
import { QueryAttendanceDailySummariesDto } from './dtos/query-attendance-daily-summaries.dto';
import { QueryUnmatchedAttendanceLogsDto } from './dtos/query-unmatched-attendance-logs.dto';
import { UpsertAttendanceDailySummaryAdjustmentDto } from './dtos/upsert-attendance-daily-summary-adjustment.dto';
import { AttendanceExceptionTypeEnum } from './enums/attendance-exception-type.enum';
import { AttendanceProcessingExceptionsService } from './attendance-processing-exceptions.service';
import { AttendanceScheduleResolverService } from './attendance-schedule-resolver.service';
import {
  attendancePunchWindow,
  isAttendancePunchInWindow,
} from './attendance-punch-window';
import { AttendanceHolidayPolicyModeEnum } from '../policies/enums/attendance-holiday-policy-mode.enum';
import {
  reconcileOvertimeMinutes,
  requiresOvertimeApproval,
} from './overtime-reconciliation.util';
import { AttendanceRoundingModeEnum } from '../policies/enums/attendance-rounding-mode.enum';
import { AttendanceProcessedEventDirectionEnum } from './enums/attendance-processed-event-direction.enum';
import { AttendancePunchTypeEnum } from '../mobile-punches/enums/attendance-punch-type.enum';
import {
  NormalizedAttendanceSummaryQuery,
  normalizeAttendanceSummaryQuery,
} from './attendance-summary-query.util';
import { HrAccessService } from '../../shared/hr-access.service';
import { AttendanceReportRow } from './reports/attendance-report.types';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import {
  buildEmployeeFullName,
  normalizeAttendanceDate,
  resolveReportLabel,
} from './reports/attendance-report.utils';

type AttendanceEventPoint = {
  id: string;
  eventTime: Date;
  rawLogId: number | null;
  source: 'processed' | 'mobile';
  direction: AttendanceProcessedEventDirectionEnum;
};

type PreparedPunchAnalysis = {
  effectivePunches: AttendanceEventPoint[];
  duplicatePunches: AttendanceEventPoint[];
  invalidPunches: AttendanceEventPoint[];
  checkInAt: Date | null;
  checkOutAt: Date | null;
  breakMinutes: number;
  breakIntervals?: AttendanceInterval[];
  hasSameTimeCheckInOut: boolean;
  usedDirectionAwarePairing: boolean;
  missingPunchCount: number;
  incompleteShiftSessions?: number;
};

type SummaryCalculationInput = {
  cutoffPassed: boolean;
  schedule: ResolvedAttendanceSchedule;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  breakMinutes: number;
  /** null = no approved leave; a status value = approved leave of that type */
  leaveStatus: AttendanceDailyStatusEnum | null;
  approvedDuty: OfficialDutyAssignment | null;
  eventCount: number;
  hasScheduleExpectation: boolean;
  noScheduleFound: boolean;
  invalidPunchCount: number;
  duplicatePunchCount: number;
  hasSameTimeCheckInOut: boolean;
  hasMultiplePunches: boolean;
  usedDirectionAwarePairing: boolean;
  missingPunchCount: number;
};

const TRACKED_WORKDAY_STATUSES: ReadonlySet<AttendanceDailyStatusEnum> =
  new Set([
    AttendanceDailyStatusEnum.PRESENT,
    AttendanceDailyStatusEnum.LATE,
    AttendanceDailyStatusEnum.EARLY_DEPARTURE,
    AttendanceDailyStatusEnum.LATE_AND_EARLY_DEPARTURE,
    AttendanceDailyStatusEnum.HALF_DAY,
    AttendanceDailyStatusEnum.ABSENT,
    AttendanceDailyStatusEnum.NO_SHIFT_SCHEDULE,
  ]);

type SummaryCalculationResult = {
  shouldPersist: boolean;
  attendanceStatus: AttendanceDailyStatusEnum;
  remarks: AttendanceDailyRemarkEnum[];
  lateMinutes: number;
  earlyDepartureMinutes: number;
  breakMinutes: number;
  workMinutes: number;
  overtimeMinutes: number;
  flags: Record<string, unknown>;
};

@Injectable()
export class AttendanceDailySummaryService {
  private readonly logger = new Logger(AttendanceDailySummaryService.name);
  private readonly calculationVersion = 7;
  private readonly duplicatePunchThresholdMs = 60 * 1000;
  private readonly preShiftWindowHours = 12;
  private readonly postShiftWindowHours = 12;

  constructor(
    @InjectRepository(AttendanceProcessedEvent)
    private readonly processedEventRepository: Repository<AttendanceProcessedEvent>,
    @InjectRepository(AttendanceDailySummary)
    private readonly dailySummaryRepository: Repository<AttendanceDailySummary>,
    @InjectRepository(AttendanceDailySummaryAdjustment)
    private readonly adjustmentRepository: Repository<AttendanceDailySummaryAdjustment>,
    @InjectRepository(AttendanceMobilePunch)
    private readonly mobilePunchRepository: Repository<AttendanceMobilePunch>,
    @InjectRepository(LeaveRequest)
    private readonly leaveRequestRepository: Repository<LeaveRequest>,
    @InjectRepository(LeaveType)
    private readonly leaveTypeRepository: Repository<LeaveType>,
    @InjectRepository(OfficialDutyAssignment)
    private readonly officialDutyRepository: Repository<OfficialDutyAssignment>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeeDeviceAssignment)
    private readonly employeeDeviceAssignmentRepository: Repository<EmployeeDeviceAssignment>,
    @InjectRepository(ShiftBreak)
    private readonly shiftBreakRepository: Repository<ShiftBreak>,
    @InjectRepository(TimetableDay)
    private readonly timetableDayRepository: Repository<TimetableDay>,
    private readonly scheduleResolver: AttendanceScheduleResolverService,
    private readonly exceptionService: AttendanceProcessingExceptionsService,
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly hrAccessService: HrAccessService,
  ) {}

  private transactionManager?: EntityManager;

  inTransaction(manager: EntityManager): AttendanceDailySummaryService {
    const scoped = new AttendanceDailySummaryService(
      manager.getRepository(AttendanceProcessedEvent),
      manager.getRepository(AttendanceDailySummary),
      manager.getRepository(AttendanceDailySummaryAdjustment),
      manager.getRepository(AttendanceMobilePunch),
      manager.getRepository(LeaveRequest),
      manager.getRepository(LeaveType),
      manager.getRepository(OfficialDutyAssignment),
      manager.getRepository(Employee),
      manager.getRepository(EmployeeDeviceAssignment),
      manager.getRepository(ShiftBreak),
      manager.getRepository(TimetableDay),
      this.scheduleResolver,
      new AttendanceProcessingExceptionsService(
        manager.getRepository(AttendanceProcessingException),
        manager.getRepository(EmployeeDeviceAssignment),
      ),
      this.leaveBalanceService,
      this.hrAccessService,
    );
    scoped.transactionManager = manager;
    return scoped;
  }

  async rebuildSummariesForRange(input: {
    companyId: number;
    startDate: string;
    endDate: string;
    employeeId?: number;
    deviceId?: number;
  }) {
    const { companyId, startDate, endDate, employeeId, deviceId } = input;

    const employeeIds = await this.resolveTargetEmployees(
      companyId,
      startDate,
      endDate,
      employeeId,
      deviceId,
    );

    if (employeeIds.length === 0) {
      return {
        employeeCount: 0,
        daysComputed: 0,
        summariesUpserted: 0,
      };
    }

    const dates = this.buildDateRange(startDate, endDate);
    let summariesUpserted = 0;
    const fiscalYearRefreshKeys = new Set<string>();

    for (const targetEmployeeId of employeeIds) {
      for (const date of dates) {
        const changed = await this.recomputeForEmployeeDate(
          companyId,
          targetEmployeeId,
          date,
          false,
          false,
        );
        if (changed) summariesUpserted += 1;
        fiscalYearRefreshKeys.add(
          `${targetEmployeeId}:${this.leaveBalanceService.getFiscalYearFromDate(
            date,
          )}`,
        );
      }
    }

    for (const key of fiscalYearRefreshKeys) {
      const [employeeIdToken, fiscalYear] = key.split(':');
      await this.refreshAttendanceAffectedLeaveBalances(
        companyId,
        Number(employeeIdToken),
        fiscalYear,
        'Attendance summary range rebuild',
      );
    }

    return {
      employeeCount: employeeIds.length,
      daysComputed: employeeIds.length * dates.length,
      summariesUpserted,
    };
  }

  async buildMissingSummariesForDate(
    companyId: number,
    attendanceDate: string,
  ) {
    const employees = await this.eligibleEmployees(
      companyId,
      attendanceDate,
      attendanceDate,
    )
      .select('employee.id', 'employeeId')
      .andWhere(
        `NOT EXISTS (
        SELECT 1 FROM attendance_daily_summaries summary
        WHERE summary.company_id = employee.company_id AND summary.employee_id = employee.id
          AND summary.attendance_date = :attendanceDate
      )`,
        { attendanceDate },
      )
      .getRawMany<{ employeeId: number }>();
    return this.rebuildSummariesForEmployeeDates({
      companyId,
      employeeDates: employees.map(({ employeeId }) => ({
        employeeId,
        attendanceDate,
      })),
      refreshLeaveBalances: false,
      automatic: true,
    });
  }

  async reconcileScheduledSummaries() {
    const companies = await this.dailySummaryRepository.manager.query<
      { company_id: number; today: string }[]
    >(
      `SELECT c.id AS company_id, (now() AT TIME ZONE COALESCE(z.name, fallback.name, 'UTC'))::date::text AS today
       FROM companies c LEFT JOIN pg_timezone_names z ON z.name = c.metadata->>'timezone'
       LEFT JOIN pg_timezone_names fallback ON fallback.name = $1
       WHERE c.status = 'active' ORDER BY c.id`,
      [process.env.APP_TIMEZONE?.trim() || DEFAULT_ATTENDANCE_TIMEZONE],
    );
    for (const { company_id: companyId, today } of companies) {
      try {
        await this.buildMissingSummariesForDate(
          companyId,
          addDaysToDateOnly(today, -1),
        );
        await this.buildMissingSummariesForDate(companyId, today);
        await this.refreshExpiredArrivalGrace([companyId]);
      } catch (error) {
        this.logger.error(
          `Scheduled attendance reconciliation failed for company ${companyId}: ${(error as Error).message}`,
        );
      }
    }
  }

  async rebuildSummariesForEmployeeDates(input: {
    companyId: number;
    employeeDates: Array<{ employeeId: number; attendanceDate: string }>;
    refreshLeaveBalances?: boolean;
    automatic?: boolean;
  }) {
    const {
      companyId,
      employeeDates,
      refreshLeaveBalances = true,
      automatic = false,
    } = input;
    const uniquePairs = new Map<
      string,
      { employeeId: number; attendanceDate: string }
    >();

    for (const employeeDate of employeeDates) {
      if (!employeeDate?.employeeId) {
        continue;
      }

      const normalizedAttendanceDate = this.normalizeDate(
        employeeDate.attendanceDate,
        'attendanceDate',
      );
      uniquePairs.set(
        `${employeeDate.employeeId}:${normalizedAttendanceDate}`,
        {
          employeeId: employeeDate.employeeId,
          attendanceDate: normalizedAttendanceDate,
        },
      );
    }

    if (uniquePairs.size === 0) {
      return {
        employeeCount: 0,
        daysComputed: 0,
        summariesUpserted: 0,
      };
    }

    let summariesUpserted = 0;
    const uniqueEmployeeIds = new Set<number>();
    const fiscalYearRefreshKeys = new Set<string>();

    const orderedEmployeeDates = Array.from(uniquePairs.values()).sort(
      (left, right) =>
        left.employeeId - right.employeeId ||
        left.attendanceDate.localeCompare(right.attendanceDate),
    );
    for (const employeeDate of orderedEmployeeDates) {
      const changed = await this.recomputeForEmployeeDate(
        companyId,
        employeeDate.employeeId,
        employeeDate.attendanceDate,
        false,
        false,
        automatic,
      );
      if (changed) {
        summariesUpserted += 1;
      }

      uniqueEmployeeIds.add(employeeDate.employeeId);
      fiscalYearRefreshKeys.add(
        `${employeeDate.employeeId}:${this.leaveBalanceService.getFiscalYearFromDate(
          employeeDate.attendanceDate,
        )}`,
      );
    }

    const earliestDateByEmployee = new Map<number, string>();
    for (const employeeDate of orderedEmployeeDates) {
      if (!earliestDateByEmployee.has(employeeDate.employeeId)) {
        earliestDateByEmployee.set(
          employeeDate.employeeId,
          employeeDate.attendanceDate,
        );
      }
    }
    for (const [employeeId, attendanceDate] of earliestDateByEmployee) {
      await this.recomputeExistingDatesAfter(
        companyId,
        employeeId,
        attendanceDate,
      );
    }

    if (refreshLeaveBalances) {
      for (const key of fiscalYearRefreshKeys) {
        const [employeeIdToken, fiscalYear] = key.split(':');
        await this.refreshAttendanceAffectedLeaveBalances(
          companyId,
          Number(employeeIdToken),
          fiscalYear,
          'Attendance summary incremental rebuild',
        );
      }
    }

    return {
      employeeCount: uniqueEmployeeIds.size,
      daysComputed: uniquePairs.size,
      summariesUpserted,
    };
  }

  async recomputeForEmployeeDate(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
    refreshLeaveBalances = true,
    reconcileFollowingOvertimeDates = true,
    automatic = false,
  ): Promise<boolean> {
    if (!this.transactionManager && this.dailySummaryRepository.manager) {
      return this.dailySummaryRepository.manager.transaction((manager) =>
        this.inTransaction(manager).recomputeForEmployeeDate(
          companyId,
          employeeId,
          attendanceDate,
          refreshLeaveBalances,
          reconcileFollowingOvertimeDates,
          automatic,
        ),
      );
    }
    const normalizedAttendanceDate = this.normalizeDate(
      attendanceDate,
      'attendanceDate',
    );
    const employee = await this.employeeRepository.findOne({
      where: { id: employeeId, company_id: companyId },
      select: {
        id: true,
        hire_date: true,
        exit_date: true,
        attendance_exempt_from: true,
        employment_status: true,
      },
      lock: this.transactionManager ? { mode: 'pessimistic_write' } : undefined,
    });

    if (!employee?.id) {
      return false;
    }

    await this.transactionManager?.query(
      'SELECT pg_advisory_xact_lock_shared(41951, $1), pg_advisory_xact_lock_shared(41957, $1)',
      [companyId],
    );

    const existing = await this.dailySummaryRepository.findOne({
      where: {
        companyId,
        employeeId,
        attendanceDate: normalizedAttendanceDate,
      },
    });

    if (existing?.finalizedAt) return false;

    const locked = await this.transactionManager?.query<{ locked: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM attendance_periods WHERE company_id = $1 AND status = 'LOCKED'
           AND $2::date BETWEEN start_date AND end_date
       ) AS locked`,
      [companyId, normalizedAttendanceDate],
    );
    if (locked?.[0]?.locked) return false;

    const history = await this.transactionManager?.query<
      Pick<Employee, 'hire_date' | 'exit_date' | 'employment_status'>[]
    >(
      'SELECT hire_date::text,exit_date::text,employment_status FROM workforce_employment_on($1,$2,$3::date)',
      [companyId, employeeId, normalizedAttendanceDate],
    );
    const employment = history?.[0] ?? employee;
    const outsideEmployment =
      (employment.employment_status !== EmploymentStatusEnum.ACTIVE &&
        !employment.exit_date) ||
      (employment.hire_date &&
        normalizedAttendanceDate < employment.hire_date) ||
      (employment.exit_date && normalizedAttendanceDate > employment.exit_date);
    if (outsideEmployment) {
      if (existing) {
        await this.dailySummaryRepository.remove(existing);
        if (refreshLeaveBalances) {
          await this.refreshAttendanceAffectedLeaveBalances(
            companyId,
            employeeId,
            this.leaveBalanceService.getFiscalYearFromDate(
              normalizedAttendanceDate,
            ),
            'Attendance summary removed outside employment dates',
          );
        }
      }
      await this.exceptionService.replaceForEmployeeDate(
        companyId,
        employeeId,
        normalizedAttendanceDate,
        [],
      );
      return false;
    }

    const preferredTimezone = await this.resolvePreferredTimezone(
      companyId,
      employeeId,
      normalizedAttendanceDate,
    );
    const baseSchedule = await this.scheduleResolver.resolveForDate(
      companyId,
      employeeId,
      normalizedAttendanceDate,
      preferredTimezone,
    );
    if (automatic && baseSchedule.autoCalculateAttendance === false)
      return false;
    const hasScheduleExpectation =
      !baseSchedule.isOffDay && !baseSchedule.isHoliday;
    const noScheduleFound =
      baseSchedule.source === 'NONE' ||
      (hasScheduleExpectation &&
        (!baseSchedule.scheduleStartAt || !baseSchedule.scheduleEndAt));

    const isAttendanceExempt = Boolean(
      employee.attendance_exempt_from &&
      normalizedAttendanceDate >= employee.attendance_exempt_from,
    );
    const [approvedLeave, approvedDuty, scheduledBreakMinutes] =
      await this.loadPlanningEvidence(
        companyId,
        employeeId,
        normalizedAttendanceDate,
        baseSchedule,
      );
    const planned = await this.resolvePlanObligation(
      companyId,
      employeeId,
      normalizedAttendanceDate,
      baseSchedule,
      approvedLeave,
      approvedDuty,
      scheduledBreakMinutes,
    );
    const plannedSnapshot = this.snapshotSchedulePlan(
      baseSchedule,
      planned.schedule,
      scheduledBreakMinutes,
      planned.excusedIntervals,
      noScheduleFound,
      hasScheduleExpectation &&
        !noScheduleFound &&
        !isAttendanceExempt &&
        !planned.leaveStatus &&
        !approvedDuty,
      planned,
      Boolean(approvedDuty),
    );
    if (this.transactionManager) {
      await this.saveDailyPlan(
        this.transactionManager,
        companyId,
        employeeId,
        normalizedAttendanceDate,
        plannedSnapshot,
      );
    }
    // These repositories share the transaction's PostgreSQL connection.
    const processedEvents = await this.findProcessedEventsForSchedule(
      companyId,
      employeeId,
      normalizedAttendanceDate,
      baseSchedule,
    );
    const mobilePunches = await this.findMobilePunchesForSchedule(
      companyId,
      employeeId,
      normalizedAttendanceDate,
      baseSchedule,
    );
    const activeAdjustment = await this.findActiveAdjustment(
      companyId,
      employeeId,
      normalizedAttendanceDate,
    );

    const events = [
      ...processedEvents.map((event) => ({
        id: `processed:${event.id}`,
        eventTime: event.eventTime,
        rawLogId: event.rawLogId,
        source: 'processed' as const,
        direction:
          event.direction ?? AttendanceProcessedEventDirectionEnum.UNKNOWN,
      })),
      ...mobilePunches.map((punch) => ({
        id: `mobile:${punch.id}`,
        eventTime: punch.punchTime,
        rawLogId: null,
        source: 'mobile' as const,
        direction: this.mapMobilePunchDirection(punch.punchType),
      })),
    ].sort(
      (left, right) => left.eventTime.getTime() - right.eventTime.getTime(),
    );
    const requiredIntervals =
      plannedSnapshot.attendanceObligation.intervals?.map(
        ({ startsAt, endsAt }) => ({
          startAt: new Date(startsAt),
          endAt: new Date(endsAt),
        }),
      ) ?? [];
    const punchAnalysis =
      (baseSchedule.shiftSessions?.length ?? 0) > 1
        ? this.prepareIndependentShiftPunches(
            events,
            baseSchedule,
            requiredIntervals,
          )
        : this.preparePunches(events, baseSchedule);
    const arrival =
      activeAdjustment?.checkInAtOverride ?? punchAnalysis.checkInAt;
    const obligation =
      arrival && planned.schedule.flexibleStartFrom
        ? await this.resolvePlanObligation(
            companyId,
            employeeId,
            normalizedAttendanceDate,
            baseSchedule,
            approvedLeave,
            approvedDuty,
            scheduledBreakMinutes,
            arrival,
          )
        : planned;
    const {
      leaveStatus,
      expectedBreakMinutes,
      authorizedMinutes,
      partialDutyMinutes,
      excusedIntervals,
    } = obligation;
    const partial = approvedLeave.partial;
    const schedule = obligation.schedule;
    let effectiveBreakMinutes =
      punchAnalysis.breakMinutes > 0
        ? punchAnalysis.breakMinutes
        : expectedBreakMinutes;
    if (
      schedule.workingIntervals?.length &&
      punchAnalysis.checkInAt &&
      punchAnalysis.checkOutAt
    ) {
      effectiveBreakMinutes =
        coveredIntervalMinutes(
          [
            ...attendanceIntervalGaps(schedule.workingIntervals),
            ...(punchAnalysis.breakIntervals ?? []),
          ],
          punchAnalysis.checkInAt,
          punchAnalysis.checkOutAt,
        ) + (punchAnalysis.breakMinutes > 0 ? 0 : expectedBreakMinutes);
    }
    const now = new Date();
    const effectiveCheckIn =
      activeAdjustment?.checkInAtOverride ?? punchAnalysis.checkInAt;
    const effectiveCheckOut =
      activeAdjustment?.checkOutAtOverride ?? punchAnalysis.checkOutAt;
    const correctedPair = Boolean(
      (activeAdjustment?.checkInAtOverride ||
        activeAdjustment?.checkOutAtOverride) &&
      effectiveCheckIn &&
      effectiveCheckOut &&
      effectiveCheckOut > effectiveCheckIn,
    );
    const processingClosesAt = this.attendanceProcessingClosesAt(
      schedule,
      Boolean(effectiveCheckIn || effectiveCheckOut),
    );
    const pendingReview =
      hasScheduleExpectation &&
      !noScheduleFound &&
      !isAttendanceExempt &&
      !(effectiveCheckIn && effectiveCheckOut) &&
      (await this.hasPendingAttendanceReview(
        companyId,
        employeeId,
        normalizedAttendanceDate,
        baseSchedule,
      ));
    const cutoffPassed =
      processingClosesAt !== null && now.getTime() >= processingClosesAt;
    const absenceThreshold = this.configuredAbsenceThreshold(schedule);
    const absenceThresholdPassed =
      absenceThreshold !== null && now.getTime() >= absenceThreshold;
    const cutoffPassedForCalculation = cutoffPassed && !pendingReview;
    const manuallyMarkedAbsent =
      activeAdjustment?.statusOverride === AttendanceDailyStatusEnum.ABSENT;

    const calculated = this.calculateSummaryValues({
      cutoffPassed: cutoffPassedForCalculation,
      schedule,
      checkInAt: punchAnalysis.checkInAt,
      checkOutAt: punchAnalysis.checkOutAt,
      breakMinutes: effectiveBreakMinutes,
      leaveStatus,
      approvedDuty,
      eventCount: punchAnalysis.effectivePunches.length,
      hasScheduleExpectation,
      noScheduleFound,
      invalidPunchCount: punchAnalysis.invalidPunches.length,
      duplicatePunchCount: punchAnalysis.duplicatePunches.length,
      hasSameTimeCheckInOut: punchAnalysis.hasSameTimeCheckInOut,
      hasMultiplePunches: punchAnalysis.effectivePunches.length > 2,
      usedDirectionAwarePairing: punchAnalysis.usedDirectionAwarePairing,
      missingPunchCount: punchAnalysis.missingPunchCount,
    });
    if (isAttendanceExempt) {
      this.applyAttendanceExemption(
        calculated,
        punchAnalysis.effectivePunches.length > 0,
      );
    }
    const summaryValues = this.applyAdjustmentToSummary(
      calculated,
      schedule,
      {
        checkInAt: punchAnalysis.checkInAt,
        checkOutAt: punchAnalysis.checkOutAt,
        breakMinutes: effectiveBreakMinutes,
      },
      {
        cutoffPassed: cutoffPassedForCalculation,
        leaveStatus,
        approvedDuty,
        eventCount: punchAnalysis.effectivePunches.length,
        hasScheduleExpectation,
        noScheduleFound,
        invalidPunchCount: punchAnalysis.invalidPunches.length,
        duplicatePunchCount: punchAnalysis.duplicatePunches.length,
        hasSameTimeCheckInOut: punchAnalysis.hasSameTimeCheckInOut,
        hasMultiplePunches: punchAnalysis.effectivePunches.length > 2,
        usedDirectionAwarePairing: punchAnalysis.usedDirectionAwarePairing,
        missingPunchCount: punchAnalysis.missingPunchCount,
      },
      activeAdjustment,
    );
    const attendanceMinutes = Number(
      summaryValues.flags.actualWorkedMinutes ?? summaryValues.workMinutes,
    );
    const nightIntervals = schedule.shiftSessions
      ? schedule.shiftSessions
          .filter((session) => session.night)
          .flatMap((session) => session.workingIntervals)
      : schedule.isNightShift &&
          schedule.scheduleStartAt &&
          schedule.scheduleEndAt
        ? (schedule.workingIntervals ?? [
            {
              startAt: schedule.scheduleStartAt,
              endAt: schedule.scheduleEndAt,
            },
          ])
        : [];
    const nightWorkMinutes =
      summaryValues.checkInAt &&
      summaryValues.checkOutAt &&
      nightIntervals.length
        ? Math.max(
            0,
            Math.min(
              attendanceMinutes,
              coveredIntervalMinutes(
                subtractAttendanceIntervals(
                  nightIntervals,
                  punchAnalysis.breakIntervals ?? [],
                ),
                summaryValues.checkInAt,
                summaryValues.checkOutAt,
              ) -
                (punchAnalysis.breakMinutes > 0
                  ? 0
                  : schedule.shiftSessions
                    ? schedule.shiftSessions.reduce(
                        (minutes, session) =>
                          minutes +
                          (session.night
                            ? (session.unpaidBreakMinutes ?? 0)
                            : 0),
                        0,
                      )
                    : expectedBreakMinutes),
            ),
          )
        : 0;
    summaryValues.flags = {
      ...summaryValues.flags,
      nightWorkMinutes,
      qualifyingShiftWork: schedule.shiftId !== null && attendanceMinutes > 0,
      worksOnRestDay: schedule.worksOnRestDay === true,
      policyId: schedule.policyId ?? null,
      attendanceProcessingClosesAt: processingClosesAt,
      attendanceReviewPending: pendingReview,
      lateAfterMinutes: schedule.lateAfterMinutes,
      processingLifecycle:
        cutoffPassedForCalculation ||
        !hasScheduleExpectation ||
        noScheduleFound ||
        isAttendanceExempt ||
        leaveStatus !== null ||
        summaryValues.flags.coveredByDuty === true
          ? 'FINALIZED'
          : schedule.scheduleStartAt && now < schedule.scheduleStartAt
            ? 'SCHEDULED'
            : schedule.scheduleEndAt && now >= schedule.scheduleEndAt
              ? 'AWAITING_FINALIZATION'
              : 'IN_PROGRESS',
      scheduledBreakMinutes: expectedBreakMinutes,
      observedBreakMinutes: punchAnalysis.breakMinutes,
      approvedOfficialDutyMinutes: partialDutyMinutes || null,
      approvedTimeOffMinutes: authorizedMinutes || null,
      approvedTimeOffType: authorizedMinutes ? approvedLeave.typeName : null,
      unpaidTimeOffMinutes:
        authorizedMinutes && partial?.leave_type?.is_paid === false
          ? authorizedMinutes
          : 0,
      expectedWorkMinutes:
        schedule.expectedWorkMinutes ??
        (schedule.scheduleStartAt && schedule.scheduleEndAt
          ? Math.max(
              0,
              Math.floor(
                (schedule.scheduleEndAt.getTime() -
                  schedule.scheduleStartAt.getTime()) /
                  60_000,
              ) - expectedBreakMinutes,
            )
          : 0),
    };

    const scheduleSnapshot = this.snapshotSchedulePlan(
      baseSchedule,
      schedule,
      scheduledBreakMinutes,
      excusedIntervals,
      noScheduleFound,
      hasScheduleExpectation &&
        !noScheduleFound &&
        !isAttendanceExempt &&
        !leaveStatus &&
        !summaryValues.flags.coveredByDuty,
      obligation,
      Boolean(approvedDuty),
    );

    const monthlyOvertimeLimit = schedule.maxOvertimeMinutesPerMonth;
    if (monthlyOvertimeLimit > 0) {
      const monthStart = `${normalizedAttendanceDate.slice(0, 7)}-01`;
      const previousDate = new Date(
        `${normalizedAttendanceDate}T00:00:00.000Z`,
      );
      previousDate.setUTCDate(previousDate.getUTCDate() - 1);
      const previousDateOnly = previousDate.toISOString().slice(0, 10);
      const previousSummaries =
        previousDateOnly >= monthStart
          ? await this.dailySummaryRepository.find({
              where: {
                companyId,
                employeeId,
                attendanceDate: Between(monthStart, previousDateOnly),
              },
              select: {
                attendanceDate: true,
                overtimeMinutes: true,
              },
            })
          : [];
      const overtimeBeforeDate = previousSummaries.reduce(
        (total, summary) => total + Math.max(0, summary.overtimeMinutes ?? 0),
        0,
      );
      const monthlyRemaining = Math.max(
        0,
        monthlyOvertimeLimit - overtimeBeforeDate,
      );
      const originalOvertimeMinutes = summaryValues.overtimeMinutes;
      summaryValues.overtimeMinutes = Math.min(
        originalOvertimeMinutes,
        monthlyRemaining,
      );
      summaryValues.flags = {
        ...summaryValues.flags,
        monthlyOvertimeLimitMinutes: monthlyOvertimeLimit,
        monthlyOvertimeUsedBeforeDateMinutes: overtimeBeforeDate,
        monthlyOvertimeCappedMinutes:
          originalOvertimeMinutes - summaryValues.overtimeMinutes,
      };
    }

    const effectivePunches = punchAnalysis.effectivePunches;
    const firstEvent = effectivePunches[0] ?? null;
    const lastEvent =
      effectivePunches.length > 0
        ? effectivePunches[effectivePunches.length - 1]
        : null;

    if (!existing && !summaryValues.shouldPersist) {
      await this.exceptionService.replaceForEmployeeDate(
        companyId,
        employeeId,
        normalizedAttendanceDate,
        [],
      );
      return false;
    }

    if (existing && !summaryValues.shouldPersist) {
      await this.dailySummaryRepository.remove(existing);
      if (reconcileFollowingOvertimeDates) {
        await this.recomputeExistingDatesAfter(
          companyId,
          employeeId,
          normalizedAttendanceDate,
        );
      }
      if (refreshLeaveBalances) {
        await this.refreshAttendanceAffectedLeaveBalances(
          companyId,
          employeeId,
          this.leaveBalanceService.getFiscalYearFromDate(
            normalizedAttendanceDate,
          ),
          'Attendance summary removed after recalculation',
        );
      }
      await this.exceptionService.replaceForEmployeeDate(
        companyId,
        employeeId,
        normalizedAttendanceDate,
        [],
      );
      return false;
    }

    const statusDimensions = classifyAttendanceStatuses({
      legacyStatus:
        summaryValues.attendanceStatus ===
          AttendanceDailyStatusEnum.MANUAL_CORRECTION &&
        typeof summaryValues.flags?.recalculatedStatus === 'string'
          ? (summaryValues.flags
              .recalculatedStatus as AttendanceDailyStatusEnum)
          : summaryValues.attendanceStatus,
      hasStatusOverride:
        Boolean(activeAdjustment?.statusOverride) &&
        summaryValues.attendanceStatus !==
          AttendanceDailyStatusEnum.MANUAL_CORRECTION,
      checkInAt: summaryValues.checkInAt,
      checkOutAt: summaryValues.checkOutAt,
      scheduleStartAt: schedule.scheduleStartAt,
      scheduleEndAt: schedule.scheduleEndAt,
      graceInMinutes: schedule.graceInMinutes,
      lateAfterMinutes: schedule.lateAfterMinutes,
      graceOutMinutes: schedule.graceOutMinutes,
      earlyLeaveAfterMinutes: schedule.earlyLeaveAfterMinutes,
      requiresCheckout: schedule.requiresCheckout,
      autoAbsentIfNoCheckin:
        schedule.autoAbsentIfNoCheckin || manuallyMarkedAbsent,
      cutoffPassed: cutoffPassed || manuallyMarkedAbsent,
      absenceThresholdPassed,
      pendingReview: pendingReview && !manuallyMarkedAbsent,
      arrivalCutoffPassed: schedule.scheduleStartAt
        ? hasArrivalGracePassed(
            schedule.scheduleStartAt,
            Math.max(schedule.graceInMinutes, schedule.lateAfterMinutes),
            now,
          )
        : cutoffPassed,
      hasInvalidPunches:
        !correctedPair &&
        (punchAnalysis.invalidPunches.length > 0 ||
          Boolean(punchAnalysis.incompleteShiftSessions) ||
          punchAnalysis.hasSameTimeCheckInOut ||
          (summaryValues.checkInAt !== null &&
            summaryValues.checkOutAt !== null &&
            summaryValues.checkOutAt <= summaryValues.checkInAt)),
      attendanceExempt: isAttendanceExempt,
    });

    // Keep the composite policy result provisional until its absence cutoff.
    const legacyAbsencePending =
      summaryValues.attendanceStatus === AttendanceDailyStatusEnum.ABSENT &&
      statusDimensions.primaryStatus !== AttendanceStatus.ABSENT &&
      !(summaryValues.checkInAt && (cutoffPassed || absenceThresholdPassed));
    const payload = {
      companyId,
      branchId: schedule.branchId,
      employeeId,
      attendanceDate: normalizedAttendanceDate,
      scheduleSource: schedule.source,
      shiftId: schedule.shiftId,
      timetableId: schedule.timetableId,
      timezone: schedule.timezone,
      scheduleStartAt: schedule.scheduleStartAt,
      scheduleEndAt: schedule.scheduleEndAt,
      checkInAt: summaryValues.checkInAt,
      checkOutAt: summaryValues.checkOutAt,
      lateMinutes: summaryValues.lateMinutes,
      earlyDepartureMinutes: summaryValues.earlyDepartureMinutes,
      workMinutes: summaryValues.workMinutes,
      breakMinutes: summaryValues.breakMinutes,
      overtimeMinutes: summaryValues.overtimeMinutes,
      attendanceStatus: legacyAbsencePending
        ? AttendanceDailyStatusEnum.PENDING
        : summaryValues.attendanceStatus,
      primaryStatus: statusDimensions.primaryStatus,
      punchStatus: statusDimensions.punchStatus,
      arrivalStatus: statusDimensions.arrivalStatus,
      departureStatus: statusDimensions.departureStatus,
      isProvisional: statusDimensions.isProvisional,
      leaveTypeName:
        statusDimensions.primaryStatus === AttendanceStatus.LEAVE
          ? approvedLeave.typeName
          : null,
      remarks: summaryValues.remarks,
      flags: summaryValues.flags,
      scheduleSnapshot,
      sourceFirstRawLogId: firstEvent?.rawLogId ?? null,
      sourceLastRawLogId: lastEvent?.rawLogId ?? null,
      calculationVersion: this.calculationVersion,
      isAdjusted: !!activeAdjustment,
      adjustedByCompanyUserId: activeAdjustment?.appliedByCompanyUserId ?? null,
      adjustedAt: activeAdjustment?.appliedAt ?? null,
      finalizedAt: null,
    };

    const savedSummary = await this.upsertDailySummary(payload, existing);

    if (activeAdjustment && activeAdjustment.summaryId !== savedSummary.id) {
      activeAdjustment.summaryId = savedSummary.id;
      await this.adjustmentRepository.save(activeAdjustment);
    }

    await this.exceptionService.replaceForEmployeeDate(
      companyId,
      employeeId,
      normalizedAttendanceDate,
      isAttendanceExempt
        ? []
        : this.buildSummaryExceptionDrafts({
            companyId,
            employeeId,
            branchId: schedule.branchId,
            deviceId: processedEvents[0]?.deviceId ?? null,
            attendanceDate: normalizedAttendanceDate,
            employeeNo: processedEvents[0]?.employeeNo ?? '',
            summaryId: savedSummary.id,
            coveredByDuty: summaryValues.flags?.coveredByDuty === true,
            punchAnalysis: {
              ...punchAnalysis,
              checkInAt: summaryValues.checkInAt,
              checkOutAt: summaryValues.checkOutAt,
              duplicatePunches: correctedPair
                ? []
                : punchAnalysis.duplicatePunches,
              invalidPunches: correctedPair ? [] : punchAnalysis.invalidPunches,
            },
            schedule,
            hasScheduleExpectation,
            noScheduleFound,
            cutoffPassed: cutoffPassedForCalculation,
          }),
    );

    if (refreshLeaveBalances) {
      await this.refreshAttendanceAffectedLeaveBalances(
        companyId,
        employeeId,
        this.leaveBalanceService.getFiscalYearFromDate(
          normalizedAttendanceDate,
        ),
        'Attendance summary recalculated',
      );
    }

    if (reconcileFollowingOvertimeDates) {
      await this.recomputeExistingDatesAfter(
        companyId,
        employeeId,
        normalizedAttendanceDate,
      );
    }

    return true;
  }

  private async recomputeExistingDatesAfter(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
  ) {
    const nextDate = new Date(`${attendanceDate}T00:00:00.000Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    const nextDateOnly = nextDate.toISOString().slice(0, 10);
    const monthEndDate = new Date(
      Date.UTC(nextDate.getUTCFullYear(), nextDate.getUTCMonth() + 1, 0),
    )
      .toISOString()
      .slice(0, 10);
    if (nextDateOnly > monthEndDate) return;

    const laterSummaries = await this.dailySummaryRepository.find({
      where: {
        companyId,
        employeeId,
        attendanceDate: Between(nextDateOnly, monthEndDate),
      },
      select: { attendanceDate: true },
      order: { attendanceDate: 'ASC' },
    });
    const laterDates = Array.from(
      new Set(
        laterSummaries
          .map((summary) => summary.attendanceDate)
          .filter((date) => date >= nextDateOnly && date <= monthEndDate),
      ),
    ).sort();
    for (const laterDate of laterDates) {
      await this.recomputeForEmployeeDate(
        companyId,
        employeeId,
        laterDate,
        false,
        false,
      );
    }
  }

  async upsertAdjustment(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
    dto: UpsertAttendanceDailySummaryAdjustmentDto,
    appliedByCompanyUserId: number | null,
    options?: {
      metadata?: Record<string, unknown> | null;
    },
    manager?: EntityManager,
  ): Promise<AttendanceDailySummary | null> {
    if (
      !manager &&
      !this.transactionManager &&
      this.adjustmentRepository.manager
    ) {
      return this.adjustmentRepository.manager.transaction((transaction) =>
        this.upsertAdjustment(
          companyId,
          employeeId,
          attendanceDate,
          dto,
          appliedByCompanyUserId,
          options,
          transaction,
        ),
      );
    }
    if (manager) {
      const employee = await manager.getRepository(Employee).findOne({
        where: { id: employeeId, company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!employee)
        throw new NotFoundException('Employee not found in this company.');
      return this.inTransaction(manager).upsertAdjustment(
        companyId,
        employeeId,
        attendanceDate,
        dto,
        appliedByCompanyUserId,
        options,
      );
    }
    const normalizedAttendanceDate = this.normalizeDate(
      attendanceDate,
      'attendanceDate',
    );
    const summary = await this.findEditableSummary(
      companyId,
      employeeId,
      normalizedAttendanceDate,
    );
    await this.adjustmentRepository
      .createQueryBuilder()
      .update(AttendanceDailySummaryAdjustment)
      .set({ isActive: false })
      .where('company_id = :companyId', { companyId })
      .andWhere('employee_id = :employeeId', { employeeId })
      .andWhere('attendance_date = :attendanceDate', {
        attendanceDate: normalizedAttendanceDate,
      })
      .andWhere('is_active = :isActive', { isActive: true })
      .execute();

    await this.adjustmentRepository.save(
      this.adjustmentRepository.create({
        companyId,
        employeeId,
        summaryId: summary?.id ?? null,
        attendanceDate: normalizedAttendanceDate,
        statusOverride: dto.attendance_status?.trim().toUpperCase() || null,
        checkInAtOverride: this.parseOptionalDate(
          dto.check_in_at,
          'check_in_at',
        ),
        checkOutAtOverride: this.parseOptionalDate(
          dto.check_out_at,
          'check_out_at',
        ),
        breakMinutesOverride: dto.break_minutes ?? null,
        workMinutesOverride: dto.worked_minutes ?? null,
        lateMinutesOverride: dto.late_minutes ?? null,
        earlyDepartureMinutesOverride: dto.early_departure_minutes ?? null,
        overtimeMinutesOverride: dto.overtime_minutes ?? null,
        notes: dto.notes?.trim() || null,
        metadata: {
          source: 'MANUAL_ADJUSTMENT',
          ...(options?.metadata ?? {}),
        },
        isActive: true,
        appliedByCompanyUserId,
      }),
    );

    await this.recomputeForEmployeeDate(
      companyId,
      employeeId,
      normalizedAttendanceDate,
    );

    return this.dailySummaryRepository.findOne({
      where: {
        companyId,
        employeeId,
        attendanceDate: normalizedAttendanceDate,
      },
    });
  }

  async clearAdjustment(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
  ): Promise<AttendanceDailySummary | null> {
    if (!this.transactionManager && this.adjustmentRepository.manager) {
      return this.adjustmentRepository.manager.transaction(async (manager) => {
        const employee = await manager.getRepository(Employee).findOne({
          where: { id: employeeId, company_id: companyId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!employee)
          throw new NotFoundException('Employee not found in this company.');
        return this.inTransaction(manager).clearAdjustment(
          companyId,
          employeeId,
          attendanceDate,
        );
      });
    }
    const normalizedAttendanceDate = this.normalizeDate(
      attendanceDate,
      'attendanceDate',
    );
    await this.findEditableSummary(
      companyId,
      employeeId,
      normalizedAttendanceDate,
    );

    await this.adjustmentRepository
      .createQueryBuilder()
      .update(AttendanceDailySummaryAdjustment)
      .set({ isActive: false })
      .where('company_id = :companyId', { companyId })
      .andWhere('employee_id = :employeeId', { employeeId })
      .andWhere('attendance_date = :attendanceDate', {
        attendanceDate: normalizedAttendanceDate,
      })
      .andWhere('is_active = :isActive', { isActive: true })
      .execute();

    await this.recomputeForEmployeeDate(
      companyId,
      employeeId,
      normalizedAttendanceDate,
    );

    return this.dailySummaryRepository.findOne({
      where: {
        companyId,
        employeeId,
        attendanceDate: normalizedAttendanceDate,
      },
    });
  }

  private async findEditableSummary(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
  ) {
    const summary = await this.dailySummaryRepository.findOne({
      where: { companyId, employeeId, attendanceDate },
    });
    if (summary?.finalizedAt)
      throw new ConflictException('Attendance is locked for this date.');
    return summary;
  }

  async findDailySummaries(
    companyId: number,
    query: QueryAttendanceDailySummariesDto,
    actor?: AuthenticatedUser,
  ) {
    const normalizedQuery = normalizeAttendanceSummaryQuery(query);
    const {
      page,
      limit,
      sortBy = 'attendance_date',
      sortOrder = SortDirection.DESC,
    } = normalizedQuery;

    const qb = this.dailySummaryRepository
      .createQueryBuilder('summary')
      .leftJoinAndSelect('summary.employee', 'employee')
      .leftJoinAndSelect('summary.shift', 'shift')
      .leftJoinAndSelect('summary.timetable', 'timetable');

    const isAccessible = await this.applyDailySummaryFilters(
      qb,
      companyId,
      normalizedQuery,
      actor,
    );

    if (!isAccessible) {
      return {
        data: [],
        meta: buildPaginationMeta(0, 0, limit, page),
      };
    }

    const sortableColumns = new Set([
      'attendance_date',
      'created_at',
      'updated_at',
      'employee_id',
      'attendance_status',
      'primary_status',
      'punch_status',
      'arrival_status',
      'departure_status',
    ]);
    const columnPropertyMap: Record<string, string> = {
      attendance_date: 'attendanceDate',
      created_at: 'createdAt',
      updated_at: 'updatedAt',
      employee_id: 'employeeId',
      attendance_status: 'attendanceStatus',
      primary_status: 'primaryStatus',
      punch_status: 'punchStatus',
      arrival_status: 'arrivalStatus',
      departure_status: 'departureStatus',
    };
    const safeSortBy = sortableColumns.has(sortBy) ? sortBy : 'attendance_date';
    const safeSortProperty = columnPropertyMap[safeSortBy] ?? safeSortBy;
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    const [rows, total] = await qb
      .orderBy(`summary.${safeSortProperty}`, direction)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: rows,
      meta: buildPaginationMeta(total, rows.length, limit, page),
    };
  }

  async refreshExpiredArrivalGrace(
    companyIds: number[],
    now = new Date(),
  ): Promise<void> {
    if (!companyIds.length) return;
    const rows = await this.dailySummaryRepository
      .createQueryBuilder('summary')
      .where('summary.company_id IN (:...companyIds)', { companyIds })
      .andWhere('summary.finalized_at IS NULL')
      .andWhere(
        `(summary.punch_status IN ('IN_PROGRESS','NOT_YET_CHECKED_IN','PENDING_REVIEW')
          OR summary.primary_status IN ('PENDING','NOT_YET_CHECKED_IN')
          OR (summary.check_in_at IS NOT NULL AND (
            (summary.primary_status = 'PRESENT' AND summary.attendance_status = 'PENDING')
            OR (summary.calculation_version < :calculationVersion
              AND summary.attendance_date >= (CAST(:now AS timestamptz) AT TIME ZONE summary.timezone)::date - 1
              AND COALESCE(summary.primary_status, summary.attendance_status::text) IN ('ABSENT','HALF_DAY','PENDING'))
          )))`,
        {
          calculationVersion: this.calculationVersion,
        },
      )
      .andWhere(
        'summary.schedule_start_at IS NOT NULL AND summary.schedule_start_at < :now',
        { now },
      )
      .getMany();
    for (const row of rows) {
      const grace = Math.max(
        Number(row.flags?.graceInMinutes) || 0,
        Number(row.flags?.lateAfterMinutes) || 0,
      );
      const closesAt = row.flags?.attendanceProcessingClosesAt;
      const legacyRecord = typeof closesAt !== 'number';
      const hasPunch = !!row.checkInAt || !!row.checkOutAt;
      const staleCalculation = row.calculationVersion < this.calculationVersion;
      const missedArrivalGrace =
        !hasPunch &&
        (legacyRecord ||
          row.arrivalStatus === AttendanceArrivalStatus.NOT_YET_CHECKED_IN) &&
        hasArrivalGracePassed(row.scheduleStartAt!, grace, now);
      const processingEnded = legacyRecord
        ? !!row.scheduleEndAt && now >= row.scheduleEndAt
        : now.getTime() >= closesAt;
      if (
        !staleCalculation &&
        !missedArrivalGrace &&
        (!processingEnded || row.flags?.attendanceReviewPending === true)
      )
        continue;
      try {
        await this.recomputeForEmployeeDate(
          row.companyId,
          row.employeeId,
          row.attendanceDate,
          true,
          true,
          true,
        );
      } catch (error) {
        this.logger.error(
          `Attendance transition failed for company ${row.companyId}, employee ${row.employeeId}, date ${row.attendanceDate}: ${(error as Error).message}`,
        );
      }
    }
  }

  /**
   * Row counts per attendance status for the same filters as
   * findDailySummaries, ignoring any status filter and pagination, so the
   * status counters show the whole result set rather than one page.
   */
  async countDailySummariesByStatus(
    companyId: number,
    query: QueryAttendanceDailySummariesDto,
    actor?: AuthenticatedUser,
  ): Promise<{
    total: number;
    counts: Record<string, number>;
    /** Counts per value of each independent status dimension. */
    dimensions: {
      primary: Record<string, number>;
      punch: Record<string, number>;
      arrival: Record<string, number>;
      departure: Record<string, number>;
    };
  }> {
    // Counters ignore every status filter so they describe the whole set.
    const normalizedQuery = normalizeAttendanceSummaryQuery({
      ...query,
      status: undefined,
      primary_status: undefined,
      punch_status: undefined,
      arrival_status: undefined,
      departure_status: undefined,
    });
    const dimensions = {
      primary: {} as Record<string, number>,
      punch: {} as Record<string, number>,
      arrival: {} as Record<string, number>,
      departure: {} as Record<string, number>,
    };
    const qb = this.dailySummaryRepository
      .createQueryBuilder('summary')
      .leftJoin('summary.employee', 'employee')
      .leftJoin('summary.shift', 'shift')
      .leftJoin('summary.timetable', 'timetable');

    const isAccessible = await this.applyDailySummaryFilters(
      qb,
      companyId,
      normalizedQuery,
      actor,
    );
    if (!isAccessible) {
      return { total: 0, counts: {}, dimensions };
    }

    const rows = await qb
      .select('summary.attendance_status', 'status')
      .addSelect('summary.primary_status', 'primary')
      .addSelect('summary.punch_status', 'punch')
      .addSelect('summary.arrival_status', 'arrival')
      .addSelect('summary.departure_status', 'departure')
      .addSelect('COUNT(summary.id)', 'count')
      .groupBy('summary.attendance_status')
      .addGroupBy('summary.primary_status')
      .addGroupBy('summary.punch_status')
      .addGroupBy('summary.arrival_status')
      .addGroupBy('summary.departure_status')
      .getRawMany<{
        status: string | null;
        primary: string | null;
        punch: string | null;
        arrival: string | null;
        departure: string | null;
        count: string | number;
      }>();

    const counts: Record<string, number> = {};
    let total = 0;
    const bump = (
      bucket: Record<string, number>,
      key: string | null,
      n: number,
    ) => {
      if (key) bucket[key] = (bucket[key] ?? 0) + n;
    };
    for (const row of rows) {
      const count = Number(row.count) || 0;
      total += count;
      bump(counts, row.status, count);
      bump(dimensions.primary, row.primary, count);
      bump(dimensions.punch, row.punch, count);
      bump(dimensions.arrival, row.arrival, count);
      bump(dimensions.departure, row.departure, count);
    }
    return { total, counts, dimensions };
  }

  /**
   * For a single-day report, streams active employees in the caller's scope
   * who have no daily summary on that date, so the report lists everyone.
   * Skipped when the query filters on summary-only fields (status, check-in
   * window, shift, timetable, late/early/overtime), because those employees
   * could never match such a filter.
   */
  async streamEmployeesWithoutSummary(
    companyId: number,
    query: QueryAttendanceDailySummariesDto,
    actor: AuthenticatedUser | undefined,
    onBatch: (rows: AttendanceReportRow[]) => Promise<void>,
    batchSize = 1000,
  ): Promise<number> {
    const q = normalizeAttendanceSummaryQuery(query);
    if (!q.fromDate || q.fromDate !== q.toDate) return 0;
    if (
      q.status ||
      q.primaryStatuses?.length ||
      q.punchStatuses?.length ||
      q.arrivalStatuses?.length ||
      q.departureStatuses?.length ||
      q.checkInAfter ||
      q.checkInBefore ||
      q.shiftId ||
      q.timetableId ||
      q.lateOnly ||
      q.earlyDepartureOnly ||
      q.overtimeOnly
    ) {
      return 0;
    }
    const date = q.fromDate;

    if (q.branchId && actor) {
      await this.hrAccessService.assertCanAccessBranch(actor, q.branchId);
    }
    const accessibleEmployeeIds = actor
      ? await this.hrAccessService.getAccessibleEmployeeIds(actor)
      : null;
    if (accessibleEmployeeIds?.length === 0) return 0;

    const branchMatch = (param: string) => `(
      employee.primary_branch_id IN (:...${param})
      OR EXISTS (
        SELECT 1
        FROM employee_departments department_assignments
        INNER JOIN departments department
          ON department.id = department_assignments.department_id
        WHERE department_assignments.employee_id = employee.id
          AND department.branch_id IN (:...${param})
      )
    )`;

    let lastEmployeeId = 0;
    let total = 0;
    while (true) {
      const qb = this.employeeRepository
        .createQueryBuilder('employee')
        .select('employee.id', 'id')
        .addSelect('employee.employee_no', 'employeeNumber')
        .addSelect('employee.first_name', 'firstName')
        .addSelect('employee.middle_name', 'middleName')
        .addSelect('employee.last_name', 'lastName')
        .where('employee.company_id = :companyId', { companyId })
        .andWhere('employee.employment_status = :active', {
          active: EmploymentStatusEnum.ACTIVE,
        })
        .andWhere(
          '(employee.hire_date IS NULL OR employee.hire_date <= :date)',
          { date },
        )
        .andWhere(
          '(employee.exit_date IS NULL OR employee.exit_date >= :date)',
          { date },
        )
        .andWhere(
          `NOT EXISTS (
            SELECT 1 FROM ${this.dailySummaryRepository.metadata.tableName} summary
            WHERE summary.company_id = employee.company_id
              AND summary.employee_id = employee.id
              AND summary.attendance_date = :date
          )`,
          { date },
        )
        .andWhere('employee.id > :lastEmployeeId', { lastEmployeeId });

      if (q.employeeId) {
        qb.andWhere('employee.id = :employeeId', { employeeId: q.employeeId });
      }
      if (q.employeeNo) {
        qb.andWhere('employee.employee_no = :employeeNo', {
          employeeNo: q.employeeNo,
        });
      }
      if (q.search) {
        qb.andWhere(
          `(
            employee.employee_no ILIKE :employeeSearch
            OR CONCAT_WS(' ', employee.first_name, employee.middle_name, employee.last_name) ILIKE :employeeSearch
          )`,
          { employeeSearch: `%${q.search.replace(/[\\%_]/g, '\\$&')}%` },
        );
      }
      if (q.branchId) {
        qb.andWhere(branchMatch('filterBranchIds'), {
          filterBranchIds: [q.branchId],
        });
      }
      if (q.departmentId) {
        qb.andWhere(
          `(
            employee.primary_department_id = :departmentId
            OR EXISTS (
              SELECT 1 FROM employee_departments department_assignments
              WHERE department_assignments.employee_id = employee.id
                AND department_assignments.department_id = :departmentId
            )
          )`,
          { departmentId: q.departmentId },
        );
      }
      if (q.organizationId) {
        qb.andWhere(
          `EXISTS (
            SELECT 1
            FROM organization_employees organization_assignments
            INNER JOIN access_organizations organization
              ON organization.id = organization_assignments.organization_id
            WHERE organization_assignments.employee_id = employee.id
              AND organization_assignments.organization_id = :organizationId
              AND organization.company_id = :companyId
          )`,
          { organizationId: q.organizationId, companyId },
        );
      }
      if (accessibleEmployeeIds) {
        qb.andWhere('employee.id IN (:...scopedEmployeeIds)', {
          scopedEmployeeIds: accessibleEmployeeIds,
        });
      }

      const rows = await qb
        .orderBy('employee.id', 'ASC')
        .limit(batchSize)
        .getRawMany<{
          id: number | string;
          employeeNumber: string;
          firstName: string;
          middleName: string | null;
          lastName: string;
        }>();
      if (rows.length === 0) break;

      await onBatch(
        rows.map((row) => ({
          summaryId: 0,
          employeeName:
            buildEmployeeFullName([
              row.firstName,
              row.middleName,
              row.lastName,
            ]) || row.employeeNumber,
          employeeNumber: row.employeeNumber,
          attendanceDate: date,
          shiftName: '—',
          timetableName: '—',
          attendanceStatus: 'No record',
          checkInAt: null,
          checkOutAt: null,
          timezone: 'UTC',
        })),
      );
      total += rows.length;
      lastEmployeeId = Number(rows[rows.length - 1].id);
      if (rows.length < batchSize) break;
    }
    return total;
  }

  async streamReportRows(
    companyId: number,
    query: QueryAttendanceDailySummariesDto,
    actor: AuthenticatedUser | undefined,
    onBatch: (rows: AttendanceReportRow[]) => Promise<void>,
    batchSize = 1000,
  ): Promise<number> {
    const normalizedQuery = normalizeAttendanceSummaryQuery(query);
    let lastSummaryId = 0;
    let totalRows = 0;

    while (true) {
      const qb = this.dailySummaryRepository
        .createQueryBuilder('summary')
        .innerJoin('summary.employee', 'employee')
        .leftJoin('summary.shift', 'shift')
        .leftJoin('summary.timetable', 'timetable')
        .select('summary.id', 'summaryId')
        .addSelect('summary.attendance_date', 'attendanceDate')
        .addSelect('summary.attendance_status', 'attendanceStatus')
        .addSelect('summary.primary_status', 'primaryStatus')
        .addSelect('summary.punch_status', 'punchStatus')
        .addSelect('summary.arrival_status', 'arrivalStatus')
        .addSelect('summary.departure_status', 'departureStatus')
        .addSelect('summary.is_provisional', 'isProvisional')
        .addSelect('summary.leave_type_name', 'leaveTypeName')
        .addSelect('summary.check_in_at', 'checkInAt')
        .addSelect('summary.check_out_at', 'checkOutAt')
        .addSelect('summary.timezone', 'timezone')
        .addSelect('summary.late_minutes', 'lateMinutes')
        .addSelect('summary.early_departure_minutes', 'earlyDepartureMinutes')
        .addSelect('summary.overtime_minutes', 'overtimeMinutes')
        .addSelect(
          `(SELECT COALESCE(SUM(request.requested_minutes), 0)
            FROM payroll_overtime_requests request
            WHERE request.company_id = summary.company_id
              AND request.employee_id = summary.employee_id
              AND request.work_date = summary.attendance_date
              AND request.status = 'APPROVED')`,
          'approvedOvertimeMinutes',
        )
        .addSelect(
          `(SELECT request.status
            FROM payroll_overtime_requests request
            WHERE request.company_id = summary.company_id
              AND request.employee_id = summary.employee_id
              AND request.work_date = summary.attendance_date
            ORDER BY request.updated_at DESC, request.id DESC
            LIMIT 1)`,
          'overtimeRequestStatus',
        )
        .addSelect(
          `(SELECT CASE WHEN policy.is_active THEN policy.treatment = 'APPROVED_HOURS_ONLY' END
            FROM payroll_policy_revisions policy
            WHERE policy.company_id = summary.company_id
              AND policy.policy_key = 'OVERTIME'
              AND policy.effective_from <= summary.attendance_date
            ORDER BY policy.effective_from DESC,policy.version DESC
            LIMIT 1)`,
          'payrollOvertimeApprovalRequired',
        )
        .addSelect('summary.flags', 'flags')
        .addSelect('employee.employee_no', 'employeeNumber')
        .addSelect('employee.first_name', 'employeeFirstName')
        .addSelect('employee.middle_name', 'employeeMiddleName')
        .addSelect('employee.last_name', 'employeeLastName')
        .addSelect('shift.name', 'shiftName')
        .addSelect('shift.code', 'shiftCode')
        .addSelect('timetable.name', 'timetableName')
        .addSelect('timetable.code', 'timetableCode');

      const isAccessible = await this.applyDailySummaryFilters(
        qb,
        companyId,
        normalizedQuery,
        actor,
      );

      if (!isAccessible) {
        return 0;
      }

      qb.andWhere('summary.id > :lastSummaryId', { lastSummaryId })
        .orderBy('summary.id', 'ASC')
        .take(batchSize);

      const rows = await qb.getRawMany<{
        summaryId: number | string;
        attendanceDate: string | Date;
        attendanceStatus: string;
        primaryStatus: string | null;
        punchStatus: string | null;
        arrivalStatus: string | null;
        departureStatus: string | null;
        isProvisional: boolean | null;
        leaveTypeName: string | null;
        checkInAt: Date | null;
        checkOutAt: Date | null;
        timezone: string;
        lateMinutes: number | string | null;
        earlyDepartureMinutes: number | string | null;
        overtimeMinutes: number | string | null;
        approvedOvertimeMinutes: number | string | null;
        overtimeRequestStatus: string | null;
        payrollOvertimeApprovalRequired: boolean | string | null;
        flags: Record<string, unknown> | null;
        employeeNumber: string;
        employeeFirstName: string;
        employeeMiddleName: string | null;
        employeeLastName: string;
        shiftName: string | null;
        shiftCode: string | null;
        timetableName: string | null;
        timetableCode: string | null;
      }>();

      if (rows.length === 0) {
        break;
      }

      const mappedRows = rows.map((row) => {
        const overtimeApprovalRequired = requiresOvertimeApproval(
          row.flags?.overtimeRequiresApproval,
          row.payrollOvertimeApprovalRequired,
        );
        const overtime = reconcileOvertimeMinutes({
          calculatedMinutes: Number(row.overtimeMinutes ?? 0),
          approvedRequestMinutes: Number(row.approvedOvertimeMinutes ?? 0),
          approvalRequired: overtimeApprovalRequired,
          requestState:
            (row.overtimeRequestStatus as
              | 'PENDING_MANAGER'
              | 'PENDING_HR'
              | 'APPROVED'
              | 'REJECTED'
              | null) ?? null,
        });
        return {
          summaryId: Number(row.summaryId),
          employeeName:
            buildEmployeeFullName([
              row.employeeFirstName,
              row.employeeMiddleName,
              row.employeeLastName,
            ]) || row.employeeNumber,
          employeeNumber: row.employeeNumber,
          attendanceDate: normalizeAttendanceDate(row.attendanceDate),
          shiftName: resolveReportLabel(row.shiftName, row.shiftCode),
          timetableName: resolveReportLabel(
            row.timetableName,
            row.timetableCode,
          ),
          attendanceStatus: row.attendanceStatus,
          ...buildStatusDimensionLabels(row),
          checkInAt: row.checkInAt ? new Date(row.checkInAt) : null,
          checkOutAt: row.checkOutAt ? new Date(row.checkOutAt) : null,
          timezone: row.timezone,
          lateMinutes: Number(row.lateMinutes ?? 0),
          earlyDepartureMinutes: Number(row.earlyDepartureMinutes ?? 0),
          overtimeMinutes: overtime.calculatedMinutes,
          approvedOvertimeMinutes: overtime.approvedMinutes,
          payableOvertimeMinutes: overtime.payableMinutes,
          overtimeApprovalRequired,
          overtimeApprovalStatus: overtime.approvalStatus,
        };
      });

      totalRows += mappedRows.length;
      lastSummaryId = mappedRows[mappedRows.length - 1].summaryId;
      await onBatch(mappedRows);

      if (rows.length < batchSize) {
        break;
      }
    }

    return totalRows;
  }

  async deletePreviousDayUnmatchedLogs(
    companyId: number,
    scheduledDate?: string,
  ): Promise<number> {
    const cutoff = scheduledDate
      ? `((CAST(:scheduledDate AS date)::timestamp AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE current_setting('TimeZone'))`
      : `((date_trunc('day', now() AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE 'Africa/Dar_es_Salaam') AT TIME ZONE current_setting('TimeZone'))`;
    const result = await this.processedEventRepository
      .createQueryBuilder()
      .delete()
      .from(AttendanceProcessedEvent)
      .where('company_id = :companyId', { companyId })
      .andWhere('employee_id IS NULL')
      .andWhere('raw_log_id IS NOT NULL')
      .andWhere(
        `created_at < ${cutoff}`,
        scheduledDate ? { scheduledDate } : {},
      )
      .andWhere(
        scheduledDate
          ? `attendance_date < CAST(:scheduledDate AS date)`
          : `attendance_date < (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date`,
      )
      .execute();
    return result.affected ?? 0;
  }

  async findUnmatchedLogs(
    companyId: number,
    query: QueryUnmatchedAttendanceLogsDto,
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'event_time',
      sortOrder = SortDirection.DESC,
      from_date,
      to_date,
      device_id,
    } = query;

    const qb = this.processedEventRepository
      .createQueryBuilder('event')
      .leftJoin('event.company', 'company')
      .addSelect(['company.id', 'company.name'])
      .leftJoin('event.branch', 'branch')
      .addSelect(['branch.id', 'branch.name'])
      .leftJoin('event.device', 'device')
      .addSelect(['device.id', 'device.deviceName'])
      .where('event.company_id = :companyId', { companyId })
      .andWhere('event.employee_id IS NULL');

    if (from_date)
      qb.andWhere('event.attendance_date >= :fromDate', {
        fromDate: from_date,
      });
    if (to_date)
      qb.andWhere('event.attendance_date <= :toDate', { toDate: to_date });
    if (device_id)
      qb.andWhere('event.device_id = :deviceId', { deviceId: device_id });

    const sortableColumns = new Set([
      'event_time',
      'attendance_date',
      'created_at',
    ]);
    const columnPropertyMap: Record<string, string> = {
      event_time: 'eventTime',
      attendance_date: 'attendanceDate',
      created_at: 'createdAt',
    };
    const safeSortBy = sortableColumns.has(sortBy) ? sortBy : 'event_time';
    const safeSortProperty = columnPropertyMap[safeSortBy] ?? safeSortBy;
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    // Joins are many-to-one, so plain OFFSET/LIMIT is safe and avoids the
    // DISTINCT sub-query TypeORM adds for skip/take; count without joins.
    const countQb = this.processedEventRepository
      .createQueryBuilder('event')
      .where('event.company_id = :companyId', { companyId })
      .andWhere('event.employee_id IS NULL');
    if (from_date)
      countQb.andWhere('event.attendance_date >= :fromDate', {
        fromDate: from_date,
      });
    if (to_date)
      countQb.andWhere('event.attendance_date <= :toDate', {
        toDate: to_date,
      });
    if (device_id)
      countQb.andWhere('event.device_id = :deviceId', {
        deviceId: device_id,
      });

    const [rows, total] = await Promise.all([
      qb
        .orderBy(`event.${safeSortProperty}`, direction)
        .addOrderBy('event.id', direction)
        .offset((page - 1) * limit)
        .limit(limit)
        .getMany(),
      countQb.getCount(),
    ]);

    const employeeNumbers = [
      ...new Set(rows.map((row) => row.employeeNo.trim()).filter(Boolean)),
    ];
    const identityEmployees = employeeNumbers.length
      ? await this.employeeRepository
          .createQueryBuilder('employee')
          .select([
            'employee.id',
            'employee.employee_no',
            'employee.first_name',
            'employee.middle_name',
            'employee.last_name',
            'employee.preferred_name',
          ])
          .where('employee.company_id = :companyId', { companyId })
          .andWhere('employee.employee_no IN (:...employeeNumbers)', {
            employeeNumbers,
          })
          .getMany()
      : [];
    const employeeNameByNumber = new Map(
      identityEmployees.map((employee) => [
        employee.employee_no,
        formatEmployeeDisplayName(employee),
      ]),
    );

    return {
      data: rows.map(({ company, branch, device, ...row }) => ({
        ...row,
        companyName: company.name,
        branchName: branch?.name ?? 'Unknown branch',
        deviceName: device?.deviceName ?? 'Unknown device',
        employeeName:
          employeeNameByNumber.get(row.employeeNo) ?? 'Unmatched employee',
      })),
      meta: buildPaginationMeta(total, rows.length, limit, page),
    };
  }

  private async applyDailySummaryFilters(
    qb: SelectQueryBuilder<AttendanceDailySummary>,
    companyId: number,
    query: NormalizedAttendanceSummaryQuery,
    actor?: AuthenticatedUser,
  ): Promise<boolean> {
    qb.where('summary.company_id = :companyId', { companyId });

    if (query.employeeId) {
      qb.andWhere('summary.employee_id = :employeeId', {
        employeeId: query.employeeId,
      });
    }

    if (query.employeeNo) {
      qb.andWhere('employee.employee_no = :employeeNo', {
        employeeNo: query.employeeNo,
      });
    }

    if (query.search) {
      qb.andWhere(
        `(
          employee.employee_no ILIKE :employeeSearch
          OR CONCAT_WS(' ', employee.first_name, employee.middle_name, employee.last_name) ILIKE :employeeSearch
          OR CONCAT_WS(' ', employee.first_name, employee.last_name) ILIKE :employeeSearch
          OR CONCAT_WS(' ', employee.preferred_name, employee.last_name) ILIKE :employeeSearch
        )`,
        { employeeSearch: `%${query.search.replace(/[\\%_]/g, '\\$&')}%` },
      );
    }

    if (query.checkInAfter) {
      qb.andWhere(
        'CAST(summary.check_in_at AS time) >= CAST(:checkInAfter AS time)',
        {
          checkInAfter: query.checkInAfter,
        },
      );
    }

    if (query.checkInBefore) {
      qb.andWhere(
        'CAST(summary.check_in_at AS time) <= CAST(:checkInBefore AS time)',
        {
          checkInBefore: query.checkInBefore,
        },
      );
    }

    if (query.fromDate) {
      qb.andWhere('summary.attendance_date >= :fromDate', {
        fromDate: query.fromDate,
      });
    }

    if (query.toDate) {
      qb.andWhere('summary.attendance_date <= :toDate', {
        toDate: query.toDate,
      });
    }

    if (query.branchId && actor) {
      await this.hrAccessService.assertCanAccessBranch(actor, query.branchId);
    }

    if (query.branchId) {
      qb.andWhere(
        `(
          summary.branch_id = :branchId
          OR employee.primary_branch_id = :branchId
          OR EXISTS (
            SELECT 1
            FROM employee_departments department_assignments
            INNER JOIN departments department
              ON department.id = department_assignments.department_id
            WHERE department_assignments.employee_id = employee.id
              AND department.branch_id = :branchId
          )
        )`,
        { branchId: query.branchId },
      );
    }

    if (query.departmentId) {
      qb.andWhere(
        `(
          employee.primary_department_id = :departmentId
          OR EXISTS (
            SELECT 1
            FROM employee_departments department_assignments
            WHERE department_assignments.employee_id = employee.id
              AND department_assignments.department_id = :departmentId
          )
        )`,
        { departmentId: query.departmentId },
      );
    }

    if (query.organizationId) {
      qb.andWhere(
        `EXISTS (
          SELECT 1
          FROM organization_employees organization_assignments
          INNER JOIN access_organizations organization
            ON organization.id = organization_assignments.organization_id
          WHERE organization_assignments.employee_id = employee.id
            AND organization_assignments.organization_id = :organizationId
            AND organization.company_id = :companyId
        )`,
        {
          organizationId: query.organizationId,
          companyId,
        },
      );
    }

    if (query.shiftId) {
      qb.andWhere('summary.shift_id = :shiftId', { shiftId: query.shiftId });
    }

    if (query.timetableId) {
      qb.andWhere('summary.timetable_id = :timetableId', {
        timetableId: query.timetableId,
      });
    }

    if (query.statuses?.length) {
      qb.andWhere('summary.attendance_status IN (:...statuses)', {
        statuses: query.statuses,
      });
    }

    // The four status dimensions filter independently of each other.
    const dimensionFilters: Array<[string, string[] | undefined]> = [
      ['primary_status', query.primaryStatuses],
      ['punch_status', query.punchStatuses],
      ['arrival_status', query.arrivalStatuses],
      ['departure_status', query.departureStatuses],
    ];
    for (const [column, values] of dimensionFilters) {
      if (values?.length) {
        qb.andWhere(`summary.${column} IN (:...${column}_values)`, {
          [`${column}_values`]: values,
        });
      }
    }

    // Apply these predicates in the shared summary query so paginated views and
    // streamed CSV/XLSX/PDF exports use identical filters and access scope.
    if (query.lateOnly) {
      qb.andWhere('COALESCE(summary.late_minutes, 0) > 0');
    }

    if (query.earlyDepartureOnly) {
      qb.andWhere('COALESCE(summary.early_departure_minutes, 0) > 0');
    }

    if (query.overtimeOnly) {
      qb.andWhere('COALESCE(summary.overtime_minutes, 0) > 0');
    }

    if (!actor) {
      return true;
    }

    const accessibleEmployeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);

    if (accessibleEmployeeIds?.length === 0) {
      return false;
    }

    if (accessibleEmployeeIds) {
      qb.andWhere('summary.employee_id IN (:...scopedEmployeeIds)', {
        scopedEmployeeIds: accessibleEmployeeIds,
      });
    }

    return true;
  }

  private async resolveTargetEmployees(
    companyId: number,
    startDate: string,
    endDate: string,
    employeeId?: number,
    deviceId?: number,
  ): Promise<number[]> {
    if (employeeId) {
      return this.filterExistingEmployeeIds(companyId, [employeeId]);
    }

    if (deviceId) {
      const [assignmentRows, eventRows] = await Promise.all([
        this.employeeDeviceAssignmentRepository
          .createQueryBuilder('assignment')
          .select('DISTINCT assignment.employee_id', 'employeeId')
          .where('assignment.company_id = :companyId', { companyId })
          .andWhere('assignment.device_id = :deviceId', { deviceId })
          .andWhere('assignment.employee_id IS NOT NULL')
          .getRawMany<{ employeeId: string }>(),
        this.processedEventRepository
          .createQueryBuilder('event')
          .select('DISTINCT event.employee_id', 'employeeId')
          .where('event.company_id = :companyId', { companyId })
          .andWhere('event.device_id = :deviceId', { deviceId })
          .andWhere('event.employee_id IS NOT NULL')
          .andWhere('event.attendance_date >= :startDate', { startDate })
          .andWhere('event.attendance_date <= :endDate', { endDate })
          .getRawMany<{ employeeId: string }>(),
      ]);

      const deviceEmployeeIds = new Set<number>();
      for (const row of [...assignmentRows, ...eventRows]) {
        const value = Number(row.employeeId);
        if (Number.isInteger(value) && value > 0) {
          deviceEmployeeIds.add(value);
        }
      }

      return this.filterExistingEmployeeIds(companyId, [...deviceEmployeeIds]);
    }

    const employees = await this.eligibleEmployees(
      companyId,
      startDate,
      endDate,
    )
      .select('employee.id', 'employeeId')
      .orderBy('employee.id', 'ASC')
      .getRawMany<{ employeeId: number }>();

    return employees.map(({ employeeId }) => employeeId);
  }

  private eligibleEmployees(
    companyId: number,
    startDate: string,
    endDate: string,
  ) {
    return this.employeeRepository
      .createQueryBuilder('employee')
      .where('employee.company_id = :companyId', { companyId })
      .andWhere(
        `EXISTS (
        SELECT 1 FROM generate_series(CAST(:startDate AS date),CAST(:endDate AS date),'1 day') work(day)
        CROSS JOIN LATERAL workforce_employment_on(employee.company_id,employee.id,work.day::date) employment
        WHERE (employment.employment_status = :active OR employment.exit_date >= work.day::date)
          AND (employment.hire_date IS NULL OR employment.hire_date <= work.day::date)
          AND (employment.exit_date IS NULL OR employment.exit_date >= work.day::date)
      )`,
        { startDate, endDate, active: EmploymentStatusEnum.ACTIVE },
      );
  }

  private async filterExistingEmployeeIds(
    companyId: number,
    employeeIds: number[],
  ): Promise<number[]> {
    const uniqueIds = Array.from(
      new Set(
        employeeIds.filter((value) => Number.isInteger(value) && value > 0),
      ),
    );

    if (uniqueIds.length === 0) {
      return [];
    }

    const rows = await this.employeeRepository
      .createQueryBuilder('employee')
      .select('employee.id', 'employeeId')
      .where('employee.id IN (:...employeeIds)', { employeeIds: uniqueIds })
      .andWhere('employee.company_id = :companyId', { companyId })
      .getRawMany<{ employeeId: string }>();

    return rows
      .map((row) => Number(row.employeeId))
      .filter((value) => Number.isInteger(value) && value > 0)
      .sort((left, right) => left - right);
  }

  private async upsertDailySummary(
    payload: Partial<AttendanceDailySummary>,
    existing: AttendanceDailySummary | null,
  ): Promise<AttendanceDailySummary> {
    if (existing) {
      const existingValues = Object.fromEntries(
        (Object.keys(payload) as (keyof AttendanceDailySummary)[]).map(
          (key) => [key, existing[key]],
        ),
      );
      if (
        isDeepStrictEqual(
          JSON.parse(JSON.stringify(existingValues)),
          JSON.parse(JSON.stringify(payload)),
        )
      ) {
        return existing;
      }
    }
    // The method is called with its repository receiver below.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const upsertFn = (
      this.dailySummaryRepository as Repository<AttendanceDailySummary> & {
        upsert?: Repository<AttendanceDailySummary>['upsert'];
      }
    ).upsert;

    if (typeof upsertFn !== 'function') {
      return existing
        ? await this.dailySummaryRepository.save(
            Object.assign(existing, payload),
          )
        : await this.dailySummaryRepository.save(
            this.dailySummaryRepository.create(payload),
          );
    }

    try {
      await upsertFn.call(this.dailySummaryRepository, payload, {
        conflictPaths: ['companyId', 'employeeId', 'attendanceDate'],
      });
    } catch (error) {
      if (!this.isDuplicateError(error)) {
        throw error;
      }
    }

    const saved = await this.dailySummaryRepository.findOne({
      where: {
        companyId: payload.companyId!,
        employeeId: payload.employeeId!,
        attendanceDate: payload.attendanceDate!,
      },
    });

    if (!saved) {
      throw new BadRequestException(
        'Attendance daily summary upsert completed without a readable record',
      );
    }

    return saved;
  }

  private isDuplicateError(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) return false;
    const err = error as QueryFailedError & { code?: string; errno?: number };
    return (
      err.code === 'ER_DUP_ENTRY' || err.errno === 1062 || err.code === '23505'
    );
  }

  private async resolvePreferredTimezone(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
  ): Promise<string | undefined> {
    const event = await this.processedEventRepository
      .createQueryBuilder('event')
      .innerJoin('event.device', 'device')
      .select(['device.timezone AS timezone'])
      .where('event.company_id = :companyId', { companyId })
      .andWhere('event.employee_id = :employeeId', { employeeId })
      .andWhere('event.attendance_date = :attendanceDate', { attendanceDate })
      .orderBy('event.event_time', 'ASC')
      .limit(1)
      .getRawOne<{ timezone?: string }>();

    if (event?.timezone?.trim()) {
      return event.timezone.trim();
    }

    return undefined;
  }

  private async findProcessedEventsForSchedule(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
    schedule: ResolvedAttendanceSchedule,
  ): Promise<AttendanceProcessedEvent[]> {
    const qb = this.processedEventRepository
      .createQueryBuilder('event')
      .where('event.company_id = :companyId', { companyId })
      .andWhere('event.employee_id = :employeeId', { employeeId })
      .andWhere('event.is_valid = :isValid', { isValid: true });

    const window = this.buildEventWindow(schedule, attendanceDate);
    if (window) {
      qb.andWhere('event.event_time >= :windowStart', {
        windowStart: window.start,
      });
      qb.andWhere('event.event_time <= :windowEnd', {
        windowEnd: window.end,
      });
    } else {
      qb.andWhere('event.attendance_date = :attendanceDate', {
        attendanceDate,
      });
    }

    return qb.orderBy('event.event_time', 'ASC').getMany();
  }

  private async findMobilePunchesForSchedule(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
    schedule: ResolvedAttendanceSchedule,
  ): Promise<AttendanceMobilePunch[]> {
    const qb = this.mobilePunchRepository
      .createQueryBuilder('punch')
      .where('punch.company_id = :companyId', { companyId })
      .andWhere('punch.employee_id = :employeeId', { employeeId })
      .andWhere('punch.is_processed = false')
      .andWhere('punch.validation_status IN (:...statuses)', {
        statuses: [
          AttendancePunchValidationStatusEnum.APPROVED,
          AttendancePunchValidationStatusEnum.OVERRIDE_APPROVED,
        ],
      });

    const window = this.buildEventWindow(schedule, attendanceDate);
    if (window) {
      qb.andWhere('punch.punch_time >= :windowStart', {
        windowStart: window.start,
      });
      qb.andWhere('punch.punch_time <= :windowEnd', {
        windowEnd: window.end,
      });
    } else {
      qb.andWhere('punch.attendance_date = :attendanceDate', {
        attendanceDate,
      });
    }

    return qb.orderBy('punch.punch_time', 'ASC').getMany();
  }

  /**
   * Punches that belong to one attendance day. The day runs 00:00–23:59 local
   * time, so the pre/post shift tolerance never reaches into the neighbouring
   * days. Only a shift that itself runs past midnight may extend beyond 23:59.
   */
  private buildEventWindow(
    schedule: ResolvedAttendanceSchedule,
    attendanceDate: string,
  ): { start: Date; end: Date } | null {
    if (!schedule.scheduleStartAt || !schedule.scheduleEndAt) {
      return null;
    }

    const tolerance = {
      start:
        schedule.scheduleStartAt.getTime() -
        this.preShiftWindowHours * 60 * 60 * 1000,
      end:
        schedule.scheduleEndAt.getTime() +
        this.postShiftWindowHours * 60 * 60 * 1000,
    };
    const day = zonedDayBounds(attendanceDate, schedule.timezone || undefined);
    const runsPastMidnight =
      schedule.scheduleEndAt.getTime() > day.end.getTime();

    return {
      start: new Date(Math.max(tolerance.start, day.start.getTime())),
      end: new Date(
        runsPastMidnight
          ? tolerance.end
          : Math.min(tolerance.end, day.end.getTime()),
      ),
    };
  }

  private attendanceProcessingClosesAt(
    schedule: ResolvedAttendanceSchedule,
    hasPunch: boolean,
  ): number | null {
    if (!schedule.scheduleEndAt) return null;
    const shiftEnd = schedule.scheduleEndAt.getTime();
    const latestEnd =
      shiftEnd +
      Math.max(
        0,
        (schedule.flexibleStartTo?.getTime() ?? 0) -
          (schedule.scheduleStartAt?.getTime() ?? 0),
      );
    if (!hasPunch) {
      const absenceThreshold = schedule.autoAbsentIfNoCheckin
        ? this.configuredAbsenceThreshold(
            schedule,
            schedule.flexibleStartTo ?? schedule.scheduleStartAt,
          )
        : null;
      if (absenceThreshold !== null) return absenceThreshold;
      return latestEnd + (schedule.noShowGraceMinutes ?? 0) * 60_000;
    }
    const lastSession = schedule.shiftSessions?.at(-1);
    const checkoutWindow = attendancePunchWindow(
      {
        ...schedule,
        punchWindows: lastSession?.punchWindows ?? schedule.punchWindows,
      },
      'OUT',
    );
    return Math.max(
      latestEnd,
      checkoutWindow.closesAt ??
        latestEnd +
          (schedule.missingCheckoutGraceMinutes ?? schedule.graceOutMinutes) *
            60_000,
    );
  }

  private configuredAbsenceThreshold(
    schedule: ResolvedAttendanceSchedule,
    startAt = schedule.scheduleStartAt,
  ): number | null {
    if (!startAt || schedule.absentAfterMinutes <= 0) return null;
    return (
      startAt.getTime() +
      (schedule.graceInMinutes + schedule.absentAfterMinutes) * 60_000
    );
  }

  private async hasPendingAttendanceReview(
    companyId: number,
    employeeId: number,
    date: string,
    schedule: ResolvedAttendanceSchedule,
  ): Promise<boolean> {
    const window = this.buildEventWindow(schedule, date);
    const rows = await this.transactionManager?.query<{ pending: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM attendance_mobile_punches WHERE company_id = $1 AND employee_id = $2
           AND attendance_date = $3 AND validation_status = 'PENDING_OVERRIDE'
         UNION ALL
         SELECT 1 FROM attendance_correction_requests WHERE company_id = $1 AND employee_id = $2
           AND attendance_date = $3 AND status IN ('submitted','pending_manager_approval','pending_hr_approval','returned_for_correction')
         UNION ALL
         SELECT 1 FROM hikvision_attendance_logs WHERE company_id = $1 AND employee_id = $2
           AND event_time BETWEEN $4::timestamp AND $5::timestamp AND processing_status IN ('PENDING','FAILED')
       ) AS pending`,
      [companyId, employeeId, date, window?.start ?? null, window?.end ?? null],
    );
    return rows?.[0]?.pending === true;
  }

  private async resolveScheduledBreakMinutes(
    schedule: ResolvedAttendanceSchedule,
    attendanceDate: string,
  ): Promise<number> {
    if (schedule.unpaidBreakMinutes !== undefined)
      return schedule.unpaidBreakMinutes;
    if (schedule.shiftId) {
      const breaks = await this.shiftBreakRepository.find({
        where: { shiftId: schedule.shiftId },
      });

      return breaks.reduce((total, item) => {
        if (item.isPaid) return total;
        return total + Math.max(0, item.durationMinutes ?? 0);
      }, 0);
    }

    if (schedule.timetableId) {
      const dayOfWeek = this.getDayOfWeek(attendanceDate);
      const day = await this.timetableDayRepository.findOne({
        where: { timetableId: schedule.timetableId, dayOfWeek },
      });
      // Timetable day breaks are only a fallback when no shift-level break
      // definition exists for the resolved schedule.
      if (day?.breakRequired) {
        return Math.max(0, day.breakMinutes ?? 0);
      }
    }

    return 0;
  }

  private prepareIndependentShiftPunches(
    events: AttendanceEventPoint[],
    schedule: ResolvedAttendanceSchedule,
    required: AttendanceInterval[],
  ): PreparedPunchAnalysis {
    const sessions = schedule.shiftSessions!;
    const boundaries = sessions
      .slice(1)
      .map(
        (session, index) =>
          (sessions[index].endAt.getTime() + session.startAt.getTime()) / 2,
      );
    const analyses = sessions.map((session, index) => {
      const segmentEvents = events.filter(({ eventTime, direction }) => {
        const time = eventTime.getTime();
        const incoming = direction === AttendanceProcessedEventDirectionEnum.IN;
        const previous = boundaries[index - 1] ?? -Infinity;
        const next = boundaries[index] ?? Infinity;
        return (
          (time > previous || (time === previous && incoming)) &&
          (time < next || (time === next && !incoming))
        );
      });
      return this.preparePunches(segmentEvents, {
        ...schedule,
        shiftSessions: undefined,
        scheduleStartAt: session.startAt,
        scheduleEndAt: session.endAt,
        workingIntervals: session.workingIntervals,
        punchWindows: session.punchWindows,
      });
    });
    const validTime = analyses.flatMap(({ checkInAt, checkOutAt }) =>
      checkInAt && checkOutAt && checkInAt < checkOutAt
        ? [{ startAt: checkInAt, endAt: checkOutAt }]
        : [],
    );
    const checkInAt =
      analyses.find((item) => item.checkInAt)?.checkInAt ?? null;
    const checkOutAt =
      analyses.findLast((item) => item.checkOutAt)?.checkOutAt ?? null;
    const breaks = analyses.flatMap((item) => item.breakIntervals ?? []);
    if (checkInAt && checkOutAt && checkInAt < checkOutAt) {
      breaks.push(
        ...subtractAttendanceIntervals(
          [{ startAt: checkInAt, endAt: checkOutAt }],
          validTime,
        ),
      );
    }
    const incompleteShiftSessions = events.length
      ? analyses.filter(
          (item, index) =>
            (!item.checkInAt ||
              (!item.checkOutAt && schedule.requiresCheckout)) &&
            required.some(
              (interval) =>
                interval.startAt < sessions[index].endAt &&
                sessions[index].startAt < interval.endAt,
            ),
        ).length
      : 0;
    return {
      effectivePunches: analyses.flatMap((item) => item.effectivePunches),
      duplicatePunches: analyses.flatMap((item) => item.duplicatePunches),
      invalidPunches: analyses.flatMap((item) => item.invalidPunches),
      checkInAt,
      checkOutAt,
      breakIntervals: breaks,
      breakMinutes: analyses.reduce(
        (minutes, item) => minutes + item.breakMinutes,
        0,
      ),
      hasSameTimeCheckInOut: analyses.some(
        (item) => item.hasSameTimeCheckInOut,
      ),
      usedDirectionAwarePairing: analyses.some(
        (item) => item.usedDirectionAwarePairing,
      ),
      missingPunchCount:
        analyses.reduce((count, item) => count + item.missingPunchCount, 0) +
        incompleteShiftSessions,
      incompleteShiftSessions,
    };
  }

  private preparePunches(
    events: AttendanceEventPoint[],
    schedule: ResolvedAttendanceSchedule,
  ): PreparedPunchAnalysis {
    const effectivePunches: AttendanceEventPoint[] = [];
    const duplicatePunches: AttendanceEventPoint[] = [];
    const invalidPunches: AttendanceEventPoint[] = [];

    const sortedEvents = [...events].sort(
      (left, right) => left.eventTime.getTime() - right.eventTime.getTime(),
    );

    for (const event of sortedEvents) {
      if (
        (event.direction === AttendanceProcessedEventDirectionEnum.IN ||
          event.direction === AttendanceProcessedEventDirectionEnum.OUT) &&
        !isAttendancePunchInWindow(schedule, event.direction, event.eventTime)
      ) {
        invalidPunches.push(event);
        continue;
      }
      const previous = effectivePunches[effectivePunches.length - 1] ?? null;

      if (
        previous &&
        event.eventTime.getTime() - previous.eventTime.getTime() <=
          this.duplicatePunchThresholdMs
      ) {
        duplicatePunches.push(event);
        continue;
      }

      effectivePunches.push(event);
    }

    if (effectivePunches.length === 0) {
      return {
        effectivePunches,
        duplicatePunches,
        invalidPunches,
        checkInAt: null,
        checkOutAt: null,
        breakMinutes: 0,
        hasSameTimeCheckInOut: false,
        usedDirectionAwarePairing: false,
        missingPunchCount: schedule.requiresCheckout ? 2 : 1,
      };
    }

    const hasAttendanceDirection = effectivePunches.some(
      (event) =>
        event.direction === AttendanceProcessedEventDirectionEnum.IN ||
        event.direction === AttendanceProcessedEventDirectionEnum.OUT,
    );

    if (!hasAttendanceDirection) {
      return this.preparePunchesByFallbackOrder(
        effectivePunches,
        duplicatePunches,
        invalidPunches,
        schedule,
      );
    }

    const inPunches = effectivePunches.filter(
      (event) => event.direction === AttendanceProcessedEventDirectionEnum.IN,
    );

    const outPunches = effectivePunches.filter(
      (event) => event.direction === AttendanceProcessedEventDirectionEnum.OUT,
    );

    const checkInAt: Date | null = inPunches[0]?.eventTime ?? null;
    let checkOutAt: Date | null = null;
    let hasSameTimeCheckInOut = false;

    if (checkInAt) {
      const validOutAfterCheckIn = outPunches.filter(
        (event) => event.eventTime.getTime() > checkInAt.getTime(),
      );

      checkOutAt =
        validOutAfterCheckIn.length > 0
          ? validOutAfterCheckIn[validOutAfterCheckIn.length - 1].eventTime
          : null;

      const invalidOutBeforeCheckIn = outPunches.filter(
        (event) => event.eventTime.getTime() <= checkInAt.getTime(),
      );

      invalidPunches.push(...invalidOutBeforeCheckIn);
    } else if (outPunches.length > 0) {
      checkOutAt = outPunches[outPunches.length - 1].eventTime;
    }

    if (
      checkInAt &&
      checkOutAt &&
      checkInAt.getTime() === checkOutAt.getTime()
    ) {
      hasSameTimeCheckInOut = true;
      invalidPunches.push(...effectivePunches);
      checkOutAt = null;
    }

    const breakIntervals = this.getDirectedBreakIntervals(
      effectivePunches,
      checkInAt,
      checkOutAt,
    );

    const missingPunchCount = Number(!checkInAt) + Number(!checkOutAt);

    return {
      effectivePunches,
      duplicatePunches,
      invalidPunches,
      checkInAt,
      checkOutAt,
      breakMinutes: this.sumBreakMinutes(breakIntervals),
      breakIntervals,
      hasSameTimeCheckInOut,
      usedDirectionAwarePairing: true,
      missingPunchCount,
    };
  }

  private preparePunchesByFallbackOrder(
    effectivePunches: AttendanceEventPoint[],
    duplicatePunches: AttendanceEventPoint[],
    invalidPunches: AttendanceEventPoint[],
    schedule: ResolvedAttendanceSchedule,
  ): PreparedPunchAnalysis {
    let checkInAt: Date | null = null;
    let checkOutAt: Date | null = null;
    let hasSameTimeCheckInOut = false;

    if (effectivePunches.length === 1) {
      const onlyPunch = effectivePunches[0];

      if (
        this.shouldTreatSinglePunchAsCheckout(schedule, onlyPunch.eventTime)
      ) {
        checkOutAt = onlyPunch.eventTime;
      } else {
        checkInAt = onlyPunch.eventTime;
      }
    } else {
      checkInAt = effectivePunches[0].eventTime;
      checkOutAt = effectivePunches[effectivePunches.length - 1].eventTime;

      if (checkOutAt.getTime() === checkInAt.getTime()) {
        hasSameTimeCheckInOut = true;
        invalidPunches.push(...effectivePunches);
        checkOutAt = null;
      } else if (checkOutAt.getTime() < checkInAt.getTime()) {
        invalidPunches.push(...effectivePunches);
        checkOutAt = null;
      }
    }

    const breakIntervals: AttendanceInterval[] = [];
    const internalPunches =
      effectivePunches.length > 2 ? effectivePunches.slice(1, -1) : [];

    for (let index = 0; index + 1 < internalPunches.length; index += 2) {
      const breakStart = internalPunches[index];
      const breakEnd = internalPunches[index + 1];

      if (breakEnd.eventTime.getTime() <= breakStart.eventTime.getTime()) {
        invalidPunches.push(breakStart, breakEnd);
        continue;
      }

      breakIntervals.push({
        startAt: breakStart.eventTime,
        endAt: breakEnd.eventTime,
      });
    }

    if (internalPunches.length % 2 === 1) {
      invalidPunches.push(internalPunches[internalPunches.length - 1]);
    }

    const missingPunchCount = Number(!checkInAt) + Number(!checkOutAt);

    return {
      effectivePunches,
      duplicatePunches,
      invalidPunches,
      checkInAt,
      checkOutAt,
      breakMinutes: this.sumBreakMinutes(breakIntervals),
      breakIntervals,
      hasSameTimeCheckInOut,
      usedDirectionAwarePairing: false,
      missingPunchCount,
    };
  }

  private getDirectedBreakIntervals(
    punches: AttendanceEventPoint[],
    checkInAt: Date | null,
    checkOutAt: Date | null,
  ): AttendanceInterval[] {
    if (!checkInAt || !checkOutAt) {
      return [];
    }

    const internalPunches = punches.filter(
      (event) =>
        event.eventTime.getTime() > checkInAt.getTime() &&
        event.eventTime.getTime() < checkOutAt.getTime(),
    );

    const intervals: AttendanceInterval[] = [];
    let breakStart: AttendanceEventPoint | null = null;

    for (const punch of internalPunches) {
      const startsBreak =
        punch.direction === AttendanceProcessedEventDirectionEnum.BREAK_OUT ||
        punch.direction === AttendanceProcessedEventDirectionEnum.OUT;
      const endsBreak =
        punch.direction === AttendanceProcessedEventDirectionEnum.BREAK_IN ||
        punch.direction === AttendanceProcessedEventDirectionEnum.IN;

      if (startsBreak) {
        breakStart = punch;
        continue;
      }

      if (
        breakStart &&
        endsBreak &&
        punch.eventTime.getTime() > breakStart.eventTime.getTime()
      ) {
        intervals.push({
          startAt: breakStart.eventTime,
          endAt: punch.eventTime,
        });
        breakStart = null;
      }
    }

    return intervals;
  }

  private sumBreakMinutes(intervals: AttendanceInterval[]): number {
    return intervals.reduce(
      (total, item) =>
        total +
        Math.floor((item.endAt.getTime() - item.startAt.getTime()) / 60_000),
      0,
    );
  }

  private mapMobilePunchDirection(
    punchType: AttendancePunchTypeEnum,
  ): AttendanceProcessedEventDirectionEnum {
    if (punchType === AttendancePunchTypeEnum.CHECK_IN) {
      return AttendanceProcessedEventDirectionEnum.IN;
    }

    if (punchType === AttendancePunchTypeEnum.CHECK_OUT) {
      return AttendanceProcessedEventDirectionEnum.OUT;
    }

    return AttendanceProcessedEventDirectionEnum.UNKNOWN;
  }

  private shouldTreatSinglePunchAsCheckout(
    schedule: ResolvedAttendanceSchedule,
    punchTime: Date,
  ): boolean {
    if (!schedule.scheduleStartAt || !schedule.scheduleEndAt) {
      return false;
    }

    const startDistance = Math.abs(
      punchTime.getTime() - schedule.scheduleStartAt.getTime(),
    );
    const endDistance = Math.abs(
      punchTime.getTime() - schedule.scheduleEndAt.getTime(),
    );

    return endDistance < startDistance;
  }

  // Exempt employees are never absent, late or early: a day they punched is
  // PRESENT, a day without punches is NOT_TRACKED. Leave, business trips,
  // holidays and off days keep their status.
  private applyAttendanceExemption(
    result: SummaryCalculationResult,
    hasPunches: boolean,
  ): void {
    if (!TRACKED_WORKDAY_STATUSES.has(result.attendanceStatus)) {
      return;
    }

    result.attendanceStatus = hasPunches
      ? AttendanceDailyStatusEnum.PRESENT
      : AttendanceDailyStatusEnum.NOT_TRACKED;
    result.lateMinutes = 0;
    result.earlyDepartureMinutes = 0;
    result.overtimeMinutes = 0;
    result.remarks = [];
    result.flags = { ...result.flags, attendanceExempt: true };
  }

  private calculateSummaryValues(
    input: SummaryCalculationInput,
  ): SummaryCalculationResult {
    const {
      cutoffPassed,
      schedule,
      checkInAt,
      checkOutAt,
      breakMinutes,
      leaveStatus,
      approvedDuty,
      eventCount,
      hasScheduleExpectation,
      noScheduleFound,
      invalidPunchCount,
      duplicatePunchCount,
      hasSameTimeCheckInOut,
      hasMultiplePunches,
      usedDirectionAwarePairing,
      missingPunchCount,
    } = input;

    const hasApprovedLeave = leaveStatus !== null;
    const coveredByDuty =
      !!approvedDuty &&
      !hasApprovedLeave &&
      !schedule.isHoliday &&
      !schedule.isOffDay;

    let attendanceStatus = AttendanceDailyStatusEnum.PENDING;
    const remarks: AttendanceDailyRemarkEnum[] = [];
    let lateMinutes = 0;
    let earlyDepartureMinutes = 0;
    let workMinutes = 0;
    let overtimeMinutes = 0;

    if (coveredByDuty) {
      attendanceStatus =
        approvedDuty.activityType === BUSINESS_TRIP_ACTIVITY_TYPE
          ? AttendanceDailyStatusEnum.BUSINESS_TRIP
          : AttendanceDailyStatusEnum.OFFICIAL_DUTY;

      // ── Priority 2: Approved leave (type-aware) ──────────────────────────────
    } else if (hasApprovedLeave) {
      attendanceStatus = leaveStatus!;

      // ── Priority 3: Holiday ──────────────────────────────────────────────────
    } else if (
      schedule.isHoliday &&
      !(
        schedule.holidayPolicyMode ===
          AttendanceHolidayPolicyModeEnum.OPTIONAL && eventCount > 0
      )
    ) {
      attendanceStatus = AttendanceDailyStatusEnum.HOLIDAY;

      // ── Priority 4: Off day ──────────────────────────────────────────────────
    } else if (schedule.isOffDay) {
      attendanceStatus = AttendanceDailyStatusEnum.OFF_DAY;
    } else if (noScheduleFound) {
      attendanceStatus = AttendanceDailyStatusEnum.NO_SHIFT_SCHEDULE;

      // ── Priority 6: Check-out exists but no check-in (orphan punch) ──────────
    } else if (!checkInAt && checkOutAt) {
      attendanceStatus = AttendanceDailyStatusEnum.PRESENT;
      remarks.push(AttendanceDailyRemarkEnum.MISSING_CHECK_IN);
      remarks.push(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED);

      // ── Priority 7: No punches at all on a working day ───────────────────────
    } else if (
      eventCount === 0 &&
      hasScheduleExpectation &&
      schedule.autoAbsentIfNoCheckin &&
      cutoffPassed
    ) {
      attendanceStatus = AttendanceDailyStatusEnum.ABSENT;
      remarks.push(
        AttendanceDailyRemarkEnum.MISSING_BOTH_CHECK_IN_AND_CHECK_OUT,
      );

      // ── Priority 8+: At least one valid check-in punch ───────────────────────
    } else if (checkInAt) {
      if (!checkOutAt && schedule.requiresCheckout && cutoffPassed) {
        remarks.push(AttendanceDailyRemarkEnum.MISSING_CHECK_OUT);
        remarks.push(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED);
      }
      attendanceStatus = AttendanceDailyStatusEnum.PRESENT;
    }

    // ── Work minutes (gross − break) ────────────────────────────────────────
    if (checkInAt && checkOutAt && checkOutAt.getTime() > checkInAt.getTime()) {
      const grossMinutes = Math.floor(
        (checkOutAt.getTime() - checkInAt.getTime()) / 60000,
      );
      workMinutes = Math.max(0, grossMinutes - Math.max(0, breakMinutes));
    }

    const useWorkedThresholds = Boolean(
      checkInAt &&
      checkOutAt &&
      checkOutAt > checkInAt &&
      (schedule.halfDayWorkMinutes || schedule.fullDayWorkMinutes),
    );
    if (
      useWorkedThresholds &&
      attendanceStatus === AttendanceDailyStatusEnum.PRESENT
    ) {
      if (workMinutes < (schedule.halfDayWorkMinutes ?? 0)) {
        attendanceStatus = AttendanceDailyStatusEnum.ABSENT;
      } else if (workMinutes < (schedule.fullDayWorkMinutes ?? 0)) {
        attendanceStatus = AttendanceDailyStatusEnum.HALF_DAY;
      }
    }

    // ── Late / half-day / absent threshold checks ────────────────────────────
    if (!coveredByDuty && checkInAt && schedule.scheduleStartAt) {
      const baseline =
        schedule.scheduleStartAt.getTime() + schedule.graceInMinutes * 60000;
      const scheduleStart = schedule.scheduleStartAt.getTime();
      const lateThreshold =
        scheduleStart +
        Math.max(0, schedule.graceInMinutes, schedule.lateAfterMinutes) * 60000;
      const halfDayThreshold = baseline + schedule.halfDayAfterMinutes * 60000;
      const absentThreshold = this.configuredAbsenceThreshold(schedule);

      if (
        (schedule.lateAfterMinutes > 0 || schedule.graceInMinutes > 0) &&
        checkInAt.getTime() > lateThreshold
      ) {
        lateMinutes = Math.floor((checkInAt.getTime() - scheduleStart) / 60000);
      }

      // Absent-by-lateness overrides PRESENT
      if (
        !useWorkedThresholds &&
        absentThreshold !== null &&
        checkInAt.getTime() > absentThreshold &&
        !hasApprovedLeave &&
        !schedule.isHoliday &&
        !schedule.isOffDay
      ) {
        attendanceStatus = AttendanceDailyStatusEnum.ABSENT;

        // Half-day overrides PRESENT only
      } else if (
        !useWorkedThresholds &&
        schedule.halfDayAfterMinutes > 0 &&
        checkInAt.getTime() > halfDayThreshold &&
        attendanceStatus === AttendanceDailyStatusEnum.PRESENT
      ) {
        attendanceStatus = AttendanceDailyStatusEnum.HALF_DAY;

        // LATE overrides PRESENT only
      } else if (
        lateMinutes > 0 &&
        attendanceStatus === AttendanceDailyStatusEnum.PRESENT
      ) {
        attendanceStatus = AttendanceDailyStatusEnum.LATE;
      }
    }

    // ── Early departure (only when both check-in and check-out are present) ──
    if (!coveredByDuty && checkInAt && checkOutAt && schedule.scheduleEndAt) {
      const allowedEarlyLeaveTime =
        schedule.scheduleEndAt.getTime() -
        (schedule.graceOutMinutes + schedule.earlyLeaveAfterMinutes) * 60000;
      if (checkOutAt.getTime() < allowedEarlyLeaveTime) {
        earlyDepartureMinutes = Math.floor(
          (allowedEarlyLeaveTime - checkOutAt.getTime()) / 60000,
        );
      }
    }

    // EARLY_DEPARTURE combined with LATE produces LATE_AND_EARLY_DEPARTURE
    if (earlyDepartureMinutes > 0) {
      if (attendanceStatus === AttendanceDailyStatusEnum.LATE) {
        attendanceStatus = AttendanceDailyStatusEnum.LATE_AND_EARLY_DEPARTURE;
      } else if (attendanceStatus === AttendanceDailyStatusEnum.PRESENT) {
        attendanceStatus = AttendanceDailyStatusEnum.EARLY_DEPARTURE;
      }
    }

    // ── Overtime ─────────────────────────────────────────────────────────────
    if (!coveredByDuty && checkInAt && checkOutAt && schedule.scheduleEndAt) {
      const overtimeStartTime =
        schedule.scheduleEndAt.getTime() +
        schedule.overtimeStartAfterMinutes * 60000;
      if (checkOutAt.getTime() > overtimeStartTime) {
        overtimeMinutes = Math.floor(
          (checkOutAt.getTime() - overtimeStartTime) / 60000,
        );
      }
    }

    if (!schedule.allowOvertime) {
      overtimeMinutes = 0;
    } else if ((schedule.isHoliday || schedule.isOffDay) && workMinutes > 0) {
      // Holiday/off-day work counts as overtime only when overtime is enabled.
      overtimeMinutes = workMinutes;
    }

    if (schedule.maxOvertimeMinutes > 0) {
      overtimeMinutes = Math.min(overtimeMinutes, schedule.maxOvertimeMinutes);
    }

    const actualWorkedMinutes = workMinutes;
    workMinutes = this.applyRounding(workMinutes, schedule.roundingMode);
    overtimeMinutes = this.applyRounding(
      overtimeMinutes,
      schedule.roundingMode,
    );

    if (overtimeMinutes > 0 && schedule.overtimeRequiresApproval) {
      if (!remarks.includes(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED)) {
        remarks.push(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED);
      }
    }

    if (
      schedule.isOffDay &&
      eventCount > 0 &&
      attendanceStatus === AttendanceDailyStatusEnum.OFF_DAY
    ) {
      attendanceStatus = AttendanceDailyStatusEnum.OFF_DAY_PRESENT;
    }

    // OVERTIME overrides PRESENT only (other statuses have higher priority)
    if (
      overtimeMinutes > 0 &&
      attendanceStatus === AttendanceDailyStatusEnum.PRESENT
    ) {
      attendanceStatus = AttendanceDailyStatusEnum.OVERTIME;
    }

    // ── Punch quality remarks ────────────────────────────────────────────────
    if (hasSameTimeCheckInOut) {
      remarks.push(AttendanceDailyRemarkEnum.CHECK_IN_OUT_SAME_TIME);
      if (!remarks.includes(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED)) {
        remarks.push(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED);
      }
    }

    if (invalidPunchCount > 0 && !hasSameTimeCheckInOut) {
      remarks.push(AttendanceDailyRemarkEnum.INVALID_PUNCH_SEQUENCE);
      if (!remarks.includes(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED)) {
        remarks.push(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED);
      }
    }

    if (hasMultiplePunches) {
      remarks.push(AttendanceDailyRemarkEnum.MULTIPLE_PUNCHES);
    }

    if (
      missingPunchCount > schedule.maxMissingPunchAllowed &&
      (cutoffPassed || !!checkOutAt) &&
      attendanceStatus !== AttendanceDailyStatusEnum.ABSENT &&
      attendanceStatus !== AttendanceDailyStatusEnum.HOLIDAY &&
      attendanceStatus !== AttendanceDailyStatusEnum.OFF_DAY &&
      attendanceStatus !== AttendanceDailyStatusEnum.OFF_DAY_PRESENT &&
      !hasApprovedLeave &&
      !coveredByDuty
    ) {
      if (missingPunchCount >= 2) {
        if (
          !remarks.includes(
            AttendanceDailyRemarkEnum.MISSING_BOTH_CHECK_IN_AND_CHECK_OUT,
          )
        ) {
          remarks.push(
            AttendanceDailyRemarkEnum.MISSING_BOTH_CHECK_IN_AND_CHECK_OUT,
          );
        }
      } else if (!checkInAt) {
        if (!remarks.includes(AttendanceDailyRemarkEnum.MISSING_CHECK_IN)) {
          remarks.push(AttendanceDailyRemarkEnum.MISSING_CHECK_IN);
        }
      } else if (schedule.requiresCheckout && !checkOutAt) {
        if (!remarks.includes(AttendanceDailyRemarkEnum.MISSING_CHECK_OUT)) {
          remarks.push(AttendanceDailyRemarkEnum.MISSING_CHECK_OUT);
        }
      }

      if (!remarks.includes(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED)) {
        remarks.push(AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED);
      }
    }

    const shouldPersist =
      eventCount > 0 ||
      hasApprovedLeave ||
      coveredByDuty ||
      schedule.isHoliday ||
      schedule.isOffDay ||
      noScheduleFound ||
      (hasScheduleExpectation && !schedule.isHoliday && !schedule.isOffDay);

    return {
      shouldPersist,
      attendanceStatus,
      remarks,
      lateMinutes,
      earlyDepartureMinutes,
      breakMinutes: Math.max(0, breakMinutes),
      workMinutes,
      overtimeMinutes,
      flags: {
        actualWorkedMinutes,
        hasApprovedLeave,
        leaveStatus,
        hasApprovedBusinessTrip:
          approvedDuty?.activityType === BUSINESS_TRIP_ACTIVITY_TYPE,
        officialDutyAssignmentId: approvedDuty?.id ?? null,
        officialDutyActivityType: approvedDuty?.activityType ?? null,
        coveredByDuty,
        isHoliday: schedule.isHoliday,
        isOffDay: schedule.isOffDay,
        eventCount,
        duplicatePunchCount,
        invalidPunchCount,
        missingPunchCount,
        usedDirectionAwarePairing,
        hasScheduleExpectation,
        noScheduleFound,
        requiresCheckout: schedule.requiresCheckout,
        missingCheckout: remarks.includes(
          AttendanceDailyRemarkEnum.MISSING_CHECK_OUT,
        ),
        scheduleSource: schedule.source,
        graceInMinutes: schedule.graceInMinutes,
        lateAfterMinutes: schedule.lateAfterMinutes,
        halfDayAfterMinutes: schedule.halfDayAfterMinutes,
        absentAfterMinutes: schedule.absentAfterMinutes,
        autoAbsentIfNoCheckin: schedule.autoAbsentIfNoCheckin,
        allowEarlyCheckin: schedule.allowEarlyCheckin,
        allowLateCheckout: schedule.allowLateCheckout,
        roundingMode: schedule.roundingMode,
        maxMissingPunchAllowed: schedule.maxMissingPunchAllowed,
        holidayPolicyMode: schedule.holidayPolicyMode,
        overtimeRequiresApproval: schedule.overtimeRequiresApproval,
      },
    };
  }

  private applyRounding(
    minutes: number,
    roundingMode: AttendanceRoundingModeEnum,
  ): number {
    if (minutes <= 0) return 0;

    const interval = 5;
    const remainder = minutes % interval;

    if (remainder === 0) return minutes;

    switch (roundingMode) {
      case AttendanceRoundingModeEnum.UP:
        return minutes + (interval - remainder);

      case AttendanceRoundingModeEnum.DOWN:
        return minutes - remainder;

      case AttendanceRoundingModeEnum.NEAREST:
      default:
        return remainder >= interval / 2
          ? minutes + (interval - remainder)
          : minutes - remainder;
    }
  }

  private applyAdjustmentToSummary(
    base: SummaryCalculationResult,
    schedule: ResolvedAttendanceSchedule,
    punches: {
      checkInAt: Date | null;
      checkOutAt: Date | null;
      breakMinutes: number;
    },
    context: Omit<
      SummaryCalculationInput,
      'schedule' | 'checkInAt' | 'checkOutAt' | 'breakMinutes'
    >,
    adjustment: AttendanceDailySummaryAdjustment | null,
  ) {
    if (!adjustment) {
      return {
        ...base,
        checkInAt: punches.checkInAt,
        checkOutAt: punches.checkOutAt,
      };
    }

    const adjustedPunches = {
      checkInAt:
        adjustment.checkInAtOverride !== null
          ? adjustment.checkInAtOverride
          : punches.checkInAt,
      checkOutAt:
        adjustment.checkOutAtOverride !== null
          ? adjustment.checkOutAtOverride
          : punches.checkOutAt,
      breakMinutes:
        adjustment.breakMinutesOverride !== null
          ? adjustment.breakMinutesOverride
          : punches.breakMinutes,
    };

    const recalculated = this.calculateSummaryValues({
      cutoffPassed: context.cutoffPassed,
      schedule,
      checkInAt: adjustedPunches.checkInAt,
      checkOutAt: adjustedPunches.checkOutAt,
      breakMinutes: adjustedPunches.breakMinutes,
      leaveStatus: context.leaveStatus,
      approvedDuty: context.approvedDuty,
      eventCount: context.eventCount,
      hasScheduleExpectation: context.hasScheduleExpectation,
      noScheduleFound: context.noScheduleFound,
      invalidPunchCount: context.invalidPunchCount,
      duplicatePunchCount: context.duplicatePunchCount,
      hasSameTimeCheckInOut: context.hasSameTimeCheckInOut,
      hasMultiplePunches: context.hasMultiplePunches,
      usedDirectionAwarePairing: context.usedDirectionAwarePairing,
      missingPunchCount:
        Number(!adjustedPunches.checkInAt) +
        Number(!adjustedPunches.checkOutAt),
    });

    // When the admin supplied an explicit status, use it; otherwise mark as
    // MANUAL_CORRECTION so the record is distinguishable from a naturally-computed one.
    const resolvedStatus =
      (adjustment.statusOverride as AttendanceDailyStatusEnum | null) ??
      AttendanceDailyStatusEnum.MANUAL_CORRECTION;

    const adjustmentRemarks: AttendanceDailyRemarkEnum[] = [
      ...recalculated.remarks,
      AttendanceDailyRemarkEnum.MANUALLY_CORRECTED,
    ];

    return {
      shouldPersist: true,
      attendanceStatus: resolvedStatus,
      remarks: adjustmentRemarks,
      lateMinutes: adjustment.lateMinutesOverride ?? recalculated.lateMinutes,
      earlyDepartureMinutes:
        adjustment.earlyDepartureMinutesOverride ??
        recalculated.earlyDepartureMinutes,
      breakMinutes:
        adjustment.breakMinutesOverride ?? recalculated.breakMinutes,
      workMinutes: adjustment.workMinutesOverride ?? recalculated.workMinutes,
      overtimeMinutes:
        adjustment.overtimeMinutesOverride ?? recalculated.overtimeMinutes,
      flags: {
        ...recalculated.flags,
        // Status derived from the corrected punches; feeds the four
        // independent status dimensions when no explicit override is set.
        recalculatedStatus: recalculated.attendanceStatus,
        manualAdjustment: {
          id: adjustment.id,
          notes: adjustment.notes,
          appliedAt: adjustment.appliedAt,
          appliedByCompanyUserId: adjustment.appliedByCompanyUserId,
        },
      },
      checkInAt: adjustedPunches.checkInAt,
      checkOutAt: adjustedPunches.checkOutAt,
    };
  }

  private buildSummaryExceptionDrafts(input: {
    companyId: number;
    employeeId: number;
    branchId: number | null;
    deviceId: number | null;
    attendanceDate: string;
    employeeNo: string;
    summaryId: number;
    coveredByDuty: boolean;
    punchAnalysis: PreparedPunchAnalysis;
    schedule: ResolvedAttendanceSchedule;
    hasScheduleExpectation: boolean;
    noScheduleFound: boolean;
    cutoffPassed: boolean;
  }) {
    const drafts: Array<{
      companyId: number;
      branchId: number | null;
      employeeId: number | null;
      summaryId: number | null;
      deviceId: number | null;
      attendanceDate: string;
      employeeNo: string;
      exceptionType: AttendanceExceptionTypeEnum;
      message: string;
      metadata?: Record<string, unknown>;
    }> = [];

    if (input.noScheduleFound) {
      drafts.push({
        companyId: input.companyId,
        branchId: input.branchId,
        employeeId: input.employeeId,
        summaryId: input.summaryId,
        deviceId: input.deviceId,
        attendanceDate: input.attendanceDate,
        employeeNo: input.employeeNo,
        exceptionType: AttendanceExceptionTypeEnum.NO_SCHEDULE_FOUND,
        message:
          'No usable work schedule could be resolved for this employee and date.',
        metadata: {
          schedule_source: input.schedule.source,
          has_schedule_expectation: input.hasScheduleExpectation,
          configuration_issue: input.schedule.remarks ?? null,
        },
      });
    }

    if (input.punchAnalysis.duplicatePunches.length > 0) {
      drafts.push({
        companyId: input.companyId,
        branchId: input.branchId,
        employeeId: input.employeeId,
        summaryId: input.summaryId,
        deviceId: input.deviceId,
        attendanceDate: input.attendanceDate,
        employeeNo: input.employeeNo,
        exceptionType: AttendanceExceptionTypeEnum.DUPLICATE_PUNCH,
        message:
          'Duplicate punches were detected within the same attendance window.',
        metadata: {
          punch_ids: input.punchAnalysis.duplicatePunches.map(
            (item) => item.id,
          ),
          raw_log_ids: input.punchAnalysis.duplicatePunches
            .map((item) => item.rawLogId)
            .filter((item): item is number => typeof item === 'number'),
        },
      });
    }

    if (input.punchAnalysis.invalidPunches.length > 0) {
      drafts.push({
        companyId: input.companyId,
        branchId: input.branchId,
        employeeId: input.employeeId,
        summaryId: input.summaryId,
        deviceId: input.deviceId,
        attendanceDate: input.attendanceDate,
        employeeNo: input.employeeNo,
        exceptionType: AttendanceExceptionTypeEnum.INVALID_PUNCH_TIME,
        message:
          'One or more punches could not be used safely in attendance calculation.',
        metadata: {
          punch_ids: input.punchAnalysis.invalidPunches.map((item) => item.id),
          raw_log_ids: input.punchAnalysis.invalidPunches
            .map((item) => item.rawLogId)
            .filter((item): item is number => typeof item === 'number'),
        },
      });
    }

    if (
      !input.coveredByDuty &&
      !input.punchAnalysis.checkInAt &&
      input.punchAnalysis.checkOutAt
    ) {
      drafts.push({
        companyId: input.companyId,
        branchId: input.branchId,
        employeeId: input.employeeId,
        summaryId: input.summaryId,
        deviceId: input.deviceId,
        attendanceDate: input.attendanceDate,
        employeeNo: input.employeeNo,
        exceptionType: AttendanceExceptionTypeEnum.MISSING_CHECK_IN,
        message:
          'Attendance day has a usable check-out punch but no usable check-in punch.',
      });
    }

    if (
      !input.coveredByDuty &&
      input.cutoffPassed &&
      input.punchAnalysis.checkInAt &&
      !input.punchAnalysis.checkOutAt &&
      input.schedule.requiresCheckout
    ) {
      drafts.push({
        companyId: input.companyId,
        branchId: input.branchId,
        employeeId: input.employeeId,
        summaryId: input.summaryId,
        deviceId: input.deviceId,
        attendanceDate: input.attendanceDate,
        employeeNo: input.employeeNo,
        exceptionType: AttendanceExceptionTypeEnum.MISSING_CHECK_OUT,
        message:
          'Attendance day has a usable check-in punch but no usable check-out punch.',
      });
    }

    return drafts;
  }

  private async findActiveAdjustment(
    companyId: number,
    employeeId: number,
    attendanceDate: string,
  ) {
    return this.adjustmentRepository.findOne({
      where: {
        companyId,
        employeeId,
        attendanceDate,
        isActive: true,
      },
      order: {
        id: 'DESC',
      },
    });
  }

  /**
   * Returns the leave status enum value for the employee on the given date,
   * or null if no approved leave exists.
   * The status is derived from the leave type's code and is_paid flag:
   *   - is_paid=false                          → UNPAID_LEAVE
   *   - code contains SICK / MEDICAL           → SICK
   *   - code contains ANNUAL / CASUAL / EARNED → ANNUAL_LEAVE
   *   - anything else                          → LEAVE
   */
  private async loadPlanningEvidence(
    companyId: number,
    employeeId: number,
    date: string,
    schedule: ResolvedAttendanceSchedule,
  ) {
    const approvedLeave = await this.resolveApprovedLeave(
      companyId,
      employeeId,
      date,
    );
    const approvedDuty = await findApprovedFullDayDuty(
      this.officialDutyRepository,
      companyId,
      employeeId,
      date,
    );
    const scheduledBreakMinutes = await this.resolveScheduledBreakMinutes(
      schedule,
      date,
    );
    return [approvedLeave, approvedDuty, scheduledBreakMinutes] as const;
  }

  private async resolvePlanObligation(
    companyId: number,
    employeeId: number,
    normalizedAttendanceDate: string,
    schedule: ResolvedAttendanceSchedule,
    approvedLeave: Awaited<
      ReturnType<AttendanceDailySummaryService['resolveApprovedLeave']>
    >,
    approvedDuty: Awaited<ReturnType<typeof findApprovedFullDayDuty>>,
    scheduledBreakMinutes: number,
    arrival?: Date | null,
  ) {
    let leaveStatus = approvedLeave.status;

    const partial = approvedLeave.partial;
    let expectedBreakMinutes = scheduledBreakMinutes;
    let authorizedMinutes = 0;
    let leaveInterval: [number, number] | null = null;
    const excusedIntervals: AttendanceInterval[] = [];
    if (
      partial &&
      schedule.scheduleStartAt &&
      schedule.scheduleEndAt &&
      !schedule.isHoliday &&
      !schedule.isOffDay
    ) {
      const start = schedule.scheduleStartAt.getTime();
      const end = schedule.scheduleEndAt.getTime();
      const net =
        schedule.expectedWorkMinutes ??
        Math.max(0, (end - start) / 60_000 - scheduledBreakMinutes);
      const [from, to] = attendanceLeaveInterval(
        partial,
        start,
        end,
        normalizedAttendanceDate,
        schedule.timezone,
      );
      if (to > from) {
        leaveInterval = [from, to];
        excusedIntervals.push({ startAt: new Date(from), endAt: new Date(to) });
        authorizedMinutes = Math.min(
          net,
          partial.duration_type === LeaveDurationTypeEnum.HALF_DAY
            ? Math.floor(net / 2)
            : schedule.workingIntervals?.length
              ? coveredIntervalMinutes(
                  schedule.workingIntervals,
                  new Date(from),
                  new Date(to),
                )
              : Math.floor((to - from) / 60_000),
        );
        if (net > 0 && authorizedMinutes >= net) {
          leaveStatus = this.mapLeaveTypeToStatus(
            partial.leave_type?.code ?? null,
            partial.leave_type?.is_paid ?? null,
          );
        }
        expectedBreakMinutes =
          partial.duration_type === LeaveDurationTypeEnum.HALF_DAY
            ? Math.ceil(scheduledBreakMinutes / 2)
            : scheduledBreakMinutes;
        schedule = {
          ...schedule,
          scheduleStartAt:
            from === start ? new Date(to) : schedule.scheduleStartAt,
          scheduleEndAt: to === end ? new Date(from) : schedule.scheduleEndAt,
          expectedWorkMinutes: Math.max(0, net - authorizedMinutes),
          fullDayWorkMinutes: Math.max(
            0,
            (schedule.fullDayWorkMinutes ?? net) - authorizedMinutes,
          ),
          halfDayWorkMinutes: Math.max(
            0,
            (schedule.halfDayWorkMinutes ?? 0) - authorizedMinutes,
          ),
          flexibleStartFrom: undefined,
          flexibleStartTo: undefined,
        };
      }
    }
    if (
      arrival &&
      schedule.scheduleStartAt &&
      schedule.scheduleEndAt &&
      schedule.flexibleStartFrom &&
      schedule.flexibleStartTo
    ) {
      const start = Math.max(
        schedule.flexibleStartFrom.getTime(),
        Math.min(schedule.flexibleStartTo.getTime(), arrival.getTime()),
      );
      const delta = start - schedule.scheduleStartAt.getTime();
      schedule = {
        ...schedule,
        scheduleStartAt: new Date(start),
        scheduleEndAt: new Date(schedule.scheduleEndAt.getTime() + delta),
        workingIntervals: schedule.workingIntervals?.map(
          ({ startAt, endAt }) => ({
            startAt: new Date(startAt.getTime() + delta),
            endAt: new Date(endAt.getTime() + delta),
          }),
        ),
      };
    }
    let partialDutyMinutes = 0;
    if (
      !approvedDuty &&
      !leaveStatus &&
      !schedule.isHoliday &&
      !schedule.isOffDay &&
      schedule.scheduleStartAt &&
      schedule.scheduleEndAt
    ) {
      const approvedActivities = await this.officialDutyRepository
        .createQueryBuilder('duty')
        .where(
          'duty.companyId = :companyId AND duty.employeeId = :employeeId',
          { companyId, employeeId },
        )
        .andWhere(
          "LOWER(duty.status) = 'approved' AND duty.startDate <= :date AND duty.endDate >= :date",
          { date: normalizedAttendanceDate },
        )
        .andWhere(
          "duty.activity_type <> 'FIELD_VISIT' AND duty.field_start_at IS NOT NULL AND duty.field_end_at IS NOT NULL",
        )
        .getMany();
      const start = schedule.scheduleStartAt.getTime();
      const end = schedule.scheduleEndAt.getTime();
      const intervals = approvedActivities
        .filter(({ fieldStartAt, fieldEndAt }) => fieldStartAt && fieldEndAt)
        .map(({ fieldStartAt, fieldEndAt }) => [
          Math.max(start, fieldStartAt!.getTime()),
          Math.min(end, fieldEndAt!.getTime()),
        ])
        .flatMap(([from, to]) =>
          leaveInterval
            ? [
                [from, Math.min(to, leaveInterval[0])],
                [Math.max(from, leaveInterval[1]), to],
              ]
            : [[from, to]],
        )
        .filter(([from, to]) => from < to)
        .sort(([left], [right]) => left - right);
      const merged: number[][] = [];
      for (const interval of intervals) {
        const previous = merged.at(-1);
        if (previous && interval[0] <= previous[1])
          previous[1] = Math.max(previous[1], interval[1]);
        else merged.push(interval);
      }
      if (merged.length) {
        const net =
          schedule.expectedWorkMinutes ??
          Math.max(0, (end - start) / 60_000 - expectedBreakMinutes);
        const dutyIntervals = merged.map(([from, to]) => ({
          startAt: new Date(from),
          endAt: new Date(to),
        }));
        excusedIntervals.push(...dutyIntervals);
        const elapsedDuty = schedule.workingIntervals?.length
          ? dutyIntervals.reduce(
              (sum, item) =>
                sum +
                coveredIntervalMinutes(
                  schedule.workingIntervals!,
                  item.startAt,
                  item.endAt,
                ),
              0,
            )
          : coveredIntervalMinutes(
              dutyIntervals,
              new Date(start),
              new Date(end),
            );
        partialDutyMinutes = Math.min(net, elapsedDuty);
        const first = merged[0];
        const last = merged.at(-1)!;
        schedule = {
          ...schedule,
          scheduleStartAt:
            first[0] === start ? new Date(first[1]) : schedule.scheduleStartAt,
          scheduleEndAt:
            last[1] === end ? new Date(last[0]) : schedule.scheduleEndAt,
          expectedWorkMinutes: Math.max(0, net - partialDutyMinutes),
          fullDayWorkMinutes: Math.max(
            0,
            (schedule.fullDayWorkMinutes ?? net) - partialDutyMinutes,
          ),
          halfDayWorkMinutes: Math.max(
            0,
            (schedule.halfDayWorkMinutes ?? 0) - partialDutyMinutes,
          ),
        };
      }
    }
    return {
      schedule,
      leaveStatus,
      expectedBreakMinutes,
      authorizedMinutes,
      partialDutyMinutes,
      excusedIntervals,
      leaveInterval,
    };
  }

  private snapshotSchedulePlan(
    baseSchedule: ResolvedAttendanceSchedule,
    schedule: ResolvedAttendanceSchedule,
    scheduledBreakMinutes: number,
    excusedIntervals: AttendanceInterval[],
    noScheduleFound: boolean,
    requiresAttendance: boolean,
    plan: Pick<
      Awaited<
        ReturnType<AttendanceDailySummaryService['resolvePlanObligation']>
      >,
      | 'leaveStatus'
      | 'authorizedMinutes'
      | 'partialDutyMinutes'
      | 'leaveInterval'
    >,
    fullDayDuty: boolean,
  ): EmployeeDailySchedule {
    const scheduledMinutes =
      baseSchedule.expectedWorkMinutes ??
      (baseSchedule.scheduleStartAt && baseSchedule.scheduleEndAt
        ? Math.max(
            0,
            Math.floor(
              (baseSchedule.scheduleEndAt.getTime() -
                baseSchedule.scheduleStartAt.getTime()) /
                60_000,
            ) - scheduledBreakMinutes,
          )
        : 0);
    const plannedIntervals =
      schedule.workingIntervals ??
      (schedule.scheduleStartAt && schedule.scheduleEndAt
        ? [{ startAt: schedule.scheduleStartAt, endAt: schedule.scheduleEndAt }]
        : []);
    const obligationIntervals = requiresAttendance
      ? subtractAttendanceIntervals(plannedIntervals, excusedIntervals)
      : [];
    const baseIntervals =
      baseSchedule.workingIntervals ??
      (baseSchedule.scheduleStartAt && baseSchedule.scheduleEndAt
        ? [
            {
              startAt: baseSchedule.scheduleStartAt,
              endAt: baseSchedule.scheduleEndAt,
            },
          ]
        : []);
    const leave = plan.leaveInterval;
    const workIntervals =
      noScheduleFound ||
      plan.leaveStatus ||
      baseSchedule.isOffDay ||
      (baseSchedule.isHoliday && baseSchedule.source !== 'MULTIPLE_SHIFTS')
        ? []
        : subtractAttendanceIntervals(
            baseIntervals,
            leave
              ? [{ startAt: new Date(leave[0]), endAt: new Date(leave[1]) }]
              : [],
          );
    return {
      classification: noScheduleFound
        ? 'NO_SCHEDULE'
        : baseSchedule.isHoliday
          ? 'HOLIDAY'
          : baseSchedule.isOffDay
            ? 'OFF_DAY'
            : 'WORKING_DAY',
      timezone: baseSchedule.timezone,
      source: baseSchedule.source,
      shiftId: baseSchedule.shiftId,
      workScheduleId: baseSchedule.timetableId,
      policyId: baseSchedule.policyId ?? null,
      branchId: baseSchedule.branchId,
      unpaidBreakMinutes: baseSchedule.unpaidBreakMinutes,
      configurationVersions: {
        shift: baseSchedule.shiftVersionId ?? null,
        workSchedule: baseSchedule.workScheduleVersionId ?? null,
        policy: baseSchedule.policyVersionId ?? null,
      },
      overrideId: baseSchedule.overrideId ?? null,
      holidayId: baseSchedule.holidayId,
      holidayName: baseSchedule.holidayName ?? null,
      effectiveFrom: baseSchedule.effectiveFrom ?? null,
      effectiveTo: baseSchedule.effectiveTo ?? null,
      remarks: baseSchedule.remarks ?? null,
      requiresCheckout: baseSchedule.requiresCheckout,
      allowOvertime: baseSchedule.allowOvertime,
      nightShift: baseSchedule.isNightShift,
      worksOnRestDay: baseSchedule.worksOnRestDay,
      shiftSessions: baseSchedule.shiftSessions?.map(
        ({ startAt, endAt, workingIntervals, ...session }) => ({
          ...session,
          startsAt: startAt.toISOString(),
          endsAt: endAt.toISOString(),
          intervals: workingIntervals.map((interval) => ({
            startsAt: interval.startAt.toISOString(),
            endsAt: interval.endAt.toISOString(),
          })),
        }),
      ),
      availability: baseSchedule.availability?.map(
        ({ kind, startAt, endAt }) => ({
          kind,
          startsAt: startAt.toISOString(),
          endsAt: endAt.toISOString(),
        }),
      ),
      scheduled: {
        startsAt: baseSchedule.scheduleStartAt?.toISOString() ?? null,
        endsAt: baseSchedule.scheduleEndAt?.toISOString() ?? null,
        workingMinutes: scheduledMinutes,
        intervals: baseSchedule.workingIntervals?.map(({ startAt, endAt }) => ({
          startsAt: startAt.toISOString(),
          endsAt: endAt.toISOString(),
        })),
      },
      attendanceObligation: {
        startsAt: requiresAttendance
          ? (schedule.scheduleStartAt?.toISOString() ?? null)
          : null,
        endsAt: requiresAttendance
          ? (schedule.scheduleEndAt?.toISOString() ?? null)
          : null,
        workingMinutes: requiresAttendance
          ? (schedule.expectedWorkMinutes ?? scheduledMinutes)
          : 0,
        intervals: obligationIntervals.map(({ startAt, endAt }) => ({
          startsAt: startAt.toISOString(),
          endsAt: endAt.toISOString(),
        })),
      },
      plannedWork: {
        startsAt: workIntervals[0]?.startAt.toISOString() ?? null,
        endsAt: workIntervals.at(-1)?.endAt.toISOString() ?? null,
        workingMinutes: workIntervals.length
          ? Math.max(0, scheduledMinutes - plan.authorizedMinutes)
          : 0,
        intervals: workIntervals.map(({ startAt, endAt }) => ({
          startsAt: startAt.toISOString(),
          endsAt: endAt.toISOString(),
        })),
      },
      approvedLeaveMinutes: plan.leaveStatus
        ? scheduledMinutes
        : plan.authorizedMinutes,
      officialDutyMinutes: fullDayDuty
        ? scheduledMinutes
        : plan.partialDutyMinutes,
    };
  }

  private async saveDailyPlan(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    date: string,
    snapshot: EmployeeDailySchedule,
  ) {
    await manager.query(
      `INSERT INTO workforce_daily_plans (company_id,employee_id,attendance_date,schedule_snapshot)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (company_id,employee_id,attendance_date) DO UPDATE
         SET schedule_snapshot=EXCLUDED.schedule_snapshot,stale=false,generated_at=clock_timestamp()
       WHERE workforce_daily_plans.stale OR workforce_daily_plans.schedule_snapshot IS DISTINCT FROM EXCLUDED.schedule_snapshot`,
      [companyId, employeeId, date, snapshot],
    );
  }

  async generateUpcomingDailyPlans(limit = 120) {
    const candidates = await this.dailySummaryRepository.manager.query<
      {
        company_id: number;
        employee_id: number;
        date: string;
      }[]
    >(
      `WITH company_dates AS MATERIALIZED (
         SELECT c.id, workforce_company_today(c.id) AS today FROM companies c WHERE c.status='active'
       )
       SELECT c.id AS company_id,e.id AS employee_id,work.date::date::text AS date
       FROM company_dates c JOIN employees e ON e.company_id=c.id
       CROSS JOIN LATERAL generate_series(c.today,c.today+6,'1 day') work(date)
       CROSS JOIN LATERAL workforce_employment_on(c.id,e.id,work.date::date) employment
       LEFT JOIN workforce_daily_plans plan ON plan.company_id=c.id AND plan.employee_id=e.id
         AND plan.attendance_date=work.date::date
       WHERE (plan.employee_id IS NULL OR plan.stale)
         AND (employment.employment_status='active' OR employment.exit_date>=work.date::date)
         AND (employment.hire_date IS NULL OR employment.hire_date<=work.date::date)
         AND (employment.exit_date IS NULL OR employment.exit_date>=work.date::date)
         AND NOT EXISTS (SELECT 1 FROM attendance_periods p WHERE p.company_id=c.id AND p.status='LOCKED'
           AND work.date::date BETWEEN p.start_date AND p.end_date)
       ORDER BY work.date,c.id,e.id LIMIT $1`,
      [limit],
    );
    let generated = 0;
    for (const {
      company_id: companyId,
      employee_id: employeeId,
      date,
    } of candidates) {
      const saved = await this.dailySummaryRepository.manager.transaction(
        async (manager) => {
          const [employee] = await manager.query<
            { attendance_exempt_from: string | null }[]
          >(
            `SELECT e.attendance_exempt_from::text FROM employees e
           CROSS JOIN LATERAL workforce_employment_on(e.company_id,e.id,$3::date) employment
           WHERE e.company_id=$1 AND e.id=$2
             AND (employment.employment_status='active' OR employment.exit_date>=$3)
             AND (employment.hire_date IS NULL OR employment.hire_date<=$3)
             AND (employment.exit_date IS NULL OR employment.exit_date>=$3)
           FOR UPDATE OF e`,
            [companyId, employeeId, date],
          );
          if (!employee) return false;
          await manager.query(
            'SELECT pg_advisory_xact_lock_shared(41951,$1), pg_advisory_xact_lock_shared(41957,$1)',
            [companyId],
          );
          const [period] = await manager.query<{ locked: boolean }[]>(
            `SELECT EXISTS (
          SELECT 1 FROM attendance_periods WHERE company_id=$1 AND status='LOCKED' AND $2::date BETWEEN start_date AND end_date
        ) locked`,
            [companyId, date],
          );
          if (period.locked) return false;
          const scoped = this.inTransaction(manager);
          const timezone = await scoped.resolvePreferredTimezone(
            companyId,
            employeeId,
            date,
          );
          const base = await this.scheduleResolver.resolveForDate(
            companyId,
            employeeId,
            date,
            timezone,
          );
          const [leave, duty, breaks] = await scoped.loadPlanningEvidence(
            companyId,
            employeeId,
            date,
            base,
          );
          const planned = await scoped.resolvePlanObligation(
            companyId,
            employeeId,
            date,
            base,
            leave,
            duty,
            breaks,
          );
          const working = !base.isHoliday && !base.isOffDay;
          const missing =
            base.source === 'NONE' ||
            (working && (!base.scheduleStartAt || !base.scheduleEndAt));
          const required =
            working &&
            !missing &&
            !planned.leaveStatus &&
            !duty &&
            (!employee.attendance_exempt_from ||
              date < employee.attendance_exempt_from);
          await scoped.saveDailyPlan(
            manager,
            companyId,
            employeeId,
            date,
            scoped.snapshotSchedulePlan(
              base,
              planned.schedule,
              breaks,
              planned.excusedIntervals,
              missing,
              required,
              planned,
              Boolean(duty),
            ),
          );
          return true;
        },
      );
      if (saved) generated++;
    }
    return generated;
  }

  private async resolveApprovedLeave(
    companyId: number,
    employeeId: number,
    date: string,
  ): Promise<{
    status: AttendanceDailyStatusEnum | null;
    typeName: string | null;
    partial?: LeaveRequest;
  }> {
    const leave = await this.findApprovedLeave(companyId, employeeId, date);
    if (!leave) return { status: null, typeName: null };
    if (
      leave.duration_type === LeaveDurationTypeEnum.HALF_DAY ||
      (leave.duration_type === LeaveDurationTypeEnum.SHORT_LEAVE &&
        leave.start_time &&
        leave.end_time)
    ) {
      return {
        status: null,
        typeName: leave.leave_type?.name ?? null,
        partial: leave,
      };
    }
    return {
      status: this.mapLeaveTypeToStatus(
        leave.leave_type?.code ?? null,
        leave.leave_type?.is_paid ?? null,
      ),
      typeName: leave.leave_type?.name ?? null,
    };
  }

  private async findApprovedLeave(
    companyId: number,
    employeeId: number,
    date: string,
  ): Promise<LeaveRequest | null> {
    return this.leaveRequestRepository
      .createQueryBuilder('leaveRequest')
      .leftJoinAndSelect('leaveRequest.leave_type', 'leaveType')
      .where('leaveRequest.company_id = :companyId', { companyId })
      .andWhere('leaveRequest.employee_id = :employeeId', { employeeId })
      .andWhere('leaveRequest.status = :status', {
        status: LeaveStatusEnum.APPROVED,
      })
      .andWhere('leaveRequest.start_date <= :date', { date })
      .andWhere('leaveRequest.end_date >= :date', { date })
      .getOne();
  }

  private mapLeaveTypeToStatus(
    code: string | null,
    isPaid: boolean | null,
  ): AttendanceDailyStatusEnum {
    // Unpaid indicator is the most reliable signal — check it first
    if (isPaid === false) return AttendanceDailyStatusEnum.UNPAID_LEAVE;

    if (!code) return AttendanceDailyStatusEnum.LEAVE;

    const upper = code.toUpperCase();
    if (upper.includes('SICK') || upper.includes('MEDICAL')) {
      return AttendanceDailyStatusEnum.SICK_LEAVE;
    }
    if (
      upper.includes('ANNUAL') ||
      upper.includes('CASUAL') ||
      upper.includes('EARNED')
    ) {
      return AttendanceDailyStatusEnum.ANNUAL_LEAVE;
    }

    return AttendanceDailyStatusEnum.LEAVE;
  }

  private buildDateRange(startDate: string, endDate: string): string[] {
    return buildDateOnlyRange(startDate, endDate);
  }

  private async refreshAttendanceAffectedLeaveBalances(
    companyId: number,
    employeeId: number,
    fiscalYear: string,
    reason: string,
  ): Promise<void> {
    // The balance refresh recomputes accrual, so it needs every field the
    // leave engine reads. Without hire_date it accrues from the leave-year
    // start, crediting mid-year hires a full year of leave.
    const employee = await this.employeeRepository.findOne({
      where: { id: employeeId },
      select: {
        id: true,
        primary_branch_id: true,
        primary_department_id: true,
        primary_position_id: true,
        grade_id: true,
        employment_type: true,
        confirmation_status: true,
        hire_date: true,
        exit_date: true,
        probation_start_date: true,
        probation_end_date: true,
        confirmation_due_date: true,
        confirmation_date: true,
        gender: true,
      },
    });

    if (!employee) {
      return;
    }

    await this.leaveBalanceService.synchronizeAttendanceImpactForEmployeeYear(
      companyId,
      employee,
      fiscalYear,
      this.transactionManager,
      reason,
    );
  }

  private normalizeDate(value: string, field: string): string {
    try {
      return normalizeDateInput(value, field);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  private parseOptionalDate(
    value: string | null | undefined,
    field: string,
  ): Date | null {
    if (value === null || value === undefined || String(value).trim() === '') {
      return null;
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid ISO date-time`);
    }

    return parsed;
  }

  private getDayOfWeek(date: string): number {
    return new Date(`${date}T00:00:00Z`).getUTCDay();
  }
}
