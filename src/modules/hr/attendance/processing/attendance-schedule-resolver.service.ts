import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AttendanceHoliday } from '../holidays/entities/holiday.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { AttendanceDevice } from '../../../access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../../../access-control/attendance-devices/enums/attendance-device-status.enum';
import { ShiftAssignmentStatusEnum } from '../shift/shift-assignments/enums/shift-assignment-status.enum';
import { ShiftAssignment } from '../shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftRotationGroup } from '../shift/shift-rotation-groups/entities/shift-rotation-group.entity';
import { ShiftRotationRule } from '../shift/shift-rotation-rules/entities/shift-rotation-rule.entity';
import { ShiftSchedule } from '../shift/shift-schedules/entities/shift-schedule.entity';
import { Shift } from '../shift/shifts/entities/shift.entity';
import { Timetable } from '../timetable/timetables/entities/timetable.entity';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { ResolvedAttendanceSchedule } from './entities/resolved-attendance-schedule.type';
import { AttendanceHolidayPolicyModeEnum } from '../policies/enums/attendance-holiday-policy-mode.enum';
import { AttendanceRoundingModeEnum } from '../policies/enums/attendance-rounding-mode.enum';
import {
  TimetableScheduleDefinition,
  TimetableScheduleGenerationService,
} from './timetable-schedule-generation.service';
import { AttendanceCompanyConfigService } from '../shared/attendance-company-config.service';
import { EmployeeWorkSchedule } from '../schedules/entities/employee-work-schedule.entity';
import { AttendanceScopeAssignmentsService } from './attendance-scope-assignments.service';

/**
 * The company policy's daily overtime limit is a ceiling: a shift or timetable
 * may only tighten it. 0 (or unset) means "no limit" on either side.
 */
export function capOvertimeMinutes(
  localLimit: number | null | undefined,
  policyLimit: number,
): number {
  const local = localLimit && localLimit > 0 ? localLimit : 0;
  const policy = policyLimit > 0 ? policyLimit : 0;
  if (!local) return policy;
  if (!policy) return local;
  return Math.min(local, policy);
}

/** Overtime needs approval when either the shift or the company policy says so. */
export function requireOvertimeApproval(
  localRequires: boolean | null | undefined,
  policyRequires: boolean,
): boolean {
  return localRequires === true || policyRequires;
}

type GlobalAttendanceConfiguration = {
  policyId?: number;
  absentAfterMinutes: number;
  allowEarlyCheckin: boolean;
  allowLateCheckout: boolean;
  allowOvertime: boolean;
  autoAbsentIfNoCheckin: boolean;
  autoMarkWeekendAsOff: boolean;
  graceInMinutes: number;
  halfDayAfterMinutes: number;
  ignoreMissingCheckoutIfHoursValid: boolean;
  lateAfterMinutes: number;
  maxOvertimeMinutes: number;
  maxOvertimeMinutesPerMonth: number;
  overtimeRequiresApproval: boolean;
  overtimeStartAfterMinutes: number;
  roundingMode: AttendanceRoundingModeEnum;
  maxMissingPunchAllowed: number;
  holidayPolicyMode: AttendanceHolidayPolicyModeEnum;
  weekendDayIndexes: Set<number>;
};

type AttendanceScheduleRangeContext = {
  branchId: number | null;
  globalConfig: GlobalAttendanceConfiguration;
  fallbackTimezone: string;
  shiftScheduleForDate?: (scheduleDate: string) => ShiftSchedule | null;
  publishedScheduleForDate?: (
    scheduleDate: string,
  ) => EmployeeWorkSchedule | null;
  shiftAssignmentForDate?: (scheduleDate: string) => ShiftAssignment | null;
  timetableDefinitionForDate?: (
    scheduleDate: string,
  ) => Promise<TimetableScheduleDefinition | null>;
};

const SCHEDULE_RANGE_RESOLUTION_CONCURRENCY = 8;

@Injectable()
export class AttendanceScheduleResolverService {
  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(AttendanceDevice)
    private readonly deviceRepository: Repository<AttendanceDevice>,
    @InjectRepository(AttendanceHoliday)
    private readonly holidayRepository: Repository<AttendanceHoliday>,
    @InjectRepository(ShiftSchedule)
    private readonly shiftScheduleRepository: Repository<ShiftSchedule>,
    @InjectRepository(EmployeeWorkSchedule)
    private readonly employeeWorkScheduleRepository: Repository<EmployeeWorkSchedule>,
    @InjectRepository(ShiftAssignment)
    private readonly shiftAssignmentRepository: Repository<ShiftAssignment>,
    @InjectRepository(ShiftRotationGroup)
    private readonly shiftRotationGroupRepository: Repository<ShiftRotationGroup>,
    @InjectRepository(ShiftRotationRule)
    private readonly shiftRotationRuleRepository: Repository<ShiftRotationRule>,
    @InjectRepository(Timetable)
    private readonly timetableRepository: Repository<Timetable>,
    @InjectRepository(Shift)
    private readonly shiftRepository: Repository<Shift>,
    private readonly timetableScheduleGenerationService: TimetableScheduleGenerationService,
    private readonly attendanceCompanyConfigService: AttendanceCompanyConfigService,
    @Optional()
    private readonly scopeAssignments?: AttendanceScopeAssignmentsService,
  ) {}
  // Runtime authority:
  //
  // 1. SHIFT_SCHEDULE
  //    Manual/specific schedule override for one date or date range.
  //    Highest priority.
  //
  // 2. PUBLISHED_EMPLOYEE_SCHEDULE
  //    Explicit employee/date roster row, published by an administrator.
  //
  // 3. SHIFT_ASSIGNMENT
  //    Direct employee shift assignment or rotation assignment.
  //    Overrides employee timetable.
  //
  // 3. EMPLOYEE_TIMETABLE
  //    Employee's normal working timetable.
  //
  // 4. COMPANY_DEFAULT_TIMETABLE
  //    Company default timetable when employee has no direct timetable.
  //
  // 5. NONE
  //    No schedule found. Policy fallback only.
  async resolveForDate(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    preferredTimezone?: string,
    sharedContext?: AttendanceScheduleRangeContext,
  ): Promise<ResolvedAttendanceSchedule> {
    // Runtime authority:
    // manual override -> published roster -> direct assignment -> timetable -> company/policy defaults
    const context =
      sharedContext ??
      (await this.createSharedContext(
        companyId,
        employeeId,
        preferredTimezone,
      ));
    const { branchId, fallbackTimezone } = context;
    const scope = await this.scopeAssignments?.resolve(
      companyId,
      employeeId,
      scheduleDate,
    );
    const globalConfig = scope?.policy?.policy_id
      ? await this.resolveGlobalConfiguration(
          companyId,
          employeeId,
          scope.policy.policy_id,
        )
      : context.globalConfig;

    const fromShiftSchedule = await this.resolveFromShiftSchedule(
      companyId,
      employeeId,
      scheduleDate,
      fallbackTimezone,
      branchId,
      globalConfig,
      context.shiftScheduleForDate,
    );
    if (fromShiftSchedule) return fromShiftSchedule;

    const fromPublishedSchedule = await this.resolveFromPublishedSchedule(
      companyId,
      employeeId,
      scheduleDate,
      fallbackTimezone,
      branchId,
      globalConfig,
      context.publishedScheduleForDate,
    );
    if (fromPublishedSchedule) return fromPublishedSchedule;

    const fromShiftAssignment = await this.resolveFromShiftAssignment(
      companyId,
      employeeId,
      scheduleDate,
      fallbackTimezone,
      branchId,
      globalConfig,
      context.shiftAssignmentForDate,
    );
    if (fromShiftAssignment) {
      return fromShiftAssignment;
    }

    const fromEmployeeTimetable =
      await this.resolveFromEmployeeTimetableDefinition(
        companyId,
        employeeId,
        scheduleDate,
        fallbackTimezone,
        branchId,
        globalConfig,
        context.timetableDefinitionForDate,
      );
    if (
      fromEmployeeTimetable &&
      (fromEmployeeTimetable.source === 'EMPLOYEE_TIMETABLE' ||
        !scope?.schedule)
    ) {
      return fromEmployeeTimetable;
    }

    if (scope?.schedule?.shift_id) {
      const source = `${scope.schedule.scope_type}_SHIFT_ASSIGNMENT`;
      if (
        !scope.schedule.working_days.includes(this.getDayOfWeek(scheduleDate))
      ) {
        const holiday = await this.resolveHoliday(
          companyId,
          branchId,
          scheduleDate,
        );
        return this.buildResolvedWithoutShift({
          employeeId,
          scheduleDate,
          source,
          timezone: fallbackTimezone,
          shiftId: null,
          timetableId: null,
          branchId,
          isOffDay: true,
          holidayId: holiday?.id ?? null,
          globalConfig,
        });
      }
      return this.resolveWithShift(
        companyId,
        employeeId,
        scheduleDate,
        scope.schedule.shift_id,
        fallbackTimezone,
        source,
        branchId,
        globalConfig,
      );
    }
    if (scope?.schedule?.timetable_id) {
      const definition =
        await this.timetableScheduleGenerationService.buildScopedScheduleDefinition(
          companyId,
          employeeId,
          scope.schedule.timetable_id,
          scheduleDate,
          scope.schedule.effective_from,
        );
      if (definition)
        return this.resolveResolvedTimetableDefinition(
          companyId,
          employeeId,
          scheduleDate,
          fallbackTimezone,
          definition,
          globalConfig,
          branchId,
        );
    }

    if (fromEmployeeTimetable) return fromEmployeeTimetable;

    const holiday = await this.resolveHoliday(
      companyId,
      branchId,
      scheduleDate,
    );
    const isWeekendOff =
      globalConfig.autoMarkWeekendAsOff &&
      globalConfig.weekendDayIndexes.has(this.getDayOfWeek(scheduleDate));

    return {
      employeeId,
      scheduleDate,
      source: 'NONE',
      policyId: globalConfig.policyId,
      timezone: fallbackTimezone,
      shiftId: null,
      timetableId: null,
      branchId,
      isOffDay: isWeekendOff,
      isHoliday: !!holiday,
      allowRemoteAttendance: false,
      allowMobileAttendance: false,
      requireGeofence: false,
      holidayId: holiday?.id ?? null,
      scheduleStartAt: null,
      scheduleEndAt: null,
      lateAfterMinutes: globalConfig.lateAfterMinutes,
      halfDayAfterMinutes: globalConfig.halfDayAfterMinutes,
      absentAfterMinutes: globalConfig.absentAfterMinutes,
      graceInMinutes: globalConfig.graceInMinutes,
      graceOutMinutes: 0,
      earlyLeaveAfterMinutes: 0,
      allowEarlyCheckin: globalConfig.allowEarlyCheckin,
      allowLateCheckout: globalConfig.allowLateCheckout,
      autoAbsentIfNoCheckin: globalConfig.autoAbsentIfNoCheckin,
      allowOvertime: globalConfig.allowOvertime,
      overtimeStartAfterMinutes: globalConfig.overtimeStartAfterMinutes,
      maxOvertimeMinutes: globalConfig.maxOvertimeMinutes,
      maxOvertimeMinutesPerMonth: globalConfig.maxOvertimeMinutesPerMonth,
      overtimeRequiresApproval: globalConfig.overtimeRequiresApproval,
      requiresCheckout: true,
      ignoreMissingCheckoutIfHoursValid:
        globalConfig.ignoreMissingCheckoutIfHoursValid,
      roundingMode: globalConfig.roundingMode,
      maxMissingPunchAllowed: globalConfig.maxMissingPunchAllowed,
      holidayPolicyMode: globalConfig.holidayPolicyMode,
    };
  }

  async resolveForDateRange(
    companyId: number,
    employeeId: number,
    scheduleDates: string[],
    preferredTimezone?: string,
  ): Promise<ResolvedAttendanceSchedule[]> {
    if (!scheduleDates.length) return [];
    const orderedDates = [...scheduleDates].sort();
    const dateFrom = orderedDates[0];
    const dateTo = orderedDates[orderedDates.length - 1];
    const [context, shiftSchedules, publishedSchedules, shiftAssignments] =
      await Promise.all([
        this.createSharedContext(companyId, employeeId, preferredTimezone),
        this.shiftScheduleRepository
          .createQueryBuilder('schedule')
          .where('schedule.company_id = :companyId', { companyId })
          .andWhere('schedule.employee_id = :employeeId', { employeeId })
          .andWhere('schedule.effective_from <= :dateTo', { dateTo })
          .andWhere(
            '(schedule.effective_to IS NULL OR schedule.effective_to >= :dateFrom)',
            { dateFrom },
          )
          .orderBy('schedule.effectiveFrom', 'DESC')
          .addOrderBy('schedule.scheduleDate', 'DESC')
          .addOrderBy('schedule.updatedAt', 'DESC')
          .getMany(),
        this.employeeWorkScheduleRepository.find({
          where: {
            companyId,
            employeeId,
            scheduleDate: In(scheduleDates),
            status: 'PUBLISHED',
          },
        }),
        this.shiftAssignmentRepository
          .createQueryBuilder('assignment')
          .where('assignment.company_id = :companyId', { companyId })
          .andWhere('assignment.employee_id = :employeeId', { employeeId })
          .andWhere('assignment.status = :status', {
            status: ShiftAssignmentStatusEnum.ACTIVE,
          })
          .andWhere('assignment.effective_from <= :dateTo', { dateTo })
          .andWhere(
            '(assignment.effective_to IS NULL OR assignment.effective_to >= :dateFrom)',
            { dateFrom },
          )
          .orderBy('assignment.isPrimary', 'DESC')
          .addOrderBy('assignment.effectiveFrom', 'DESC')
          .getMany(),
      ]);
    context.shiftScheduleForDate = (scheduleDate) =>
      shiftSchedules.find(
        (schedule) =>
          schedule.effectiveFrom <= scheduleDate &&
          (!schedule.effectiveTo || schedule.effectiveTo >= scheduleDate),
      ) ?? null;
    const publishedByDate = new Map(
      publishedSchedules.map((schedule) => [schedule.scheduleDate, schedule]),
    );
    context.publishedScheduleForDate = (scheduleDate) =>
      publishedByDate.get(scheduleDate) ?? null;
    context.shiftAssignmentForDate = (scheduleDate) =>
      shiftAssignments.find(
        (assignment) =>
          assignment.effectiveFrom <= scheduleDate &&
          (!assignment.effectiveTo || assignment.effectiveTo >= scheduleDate),
      ) ?? null;
    let definitionsPromise: Promise<
      Map<string, TimetableScheduleDefinition | null>
    > | null = null;
    context.timetableDefinitionForDate = async (scheduleDate) => {
      definitionsPromise ??= this.timetableScheduleGenerationService
        .buildScheduleDefinitions(companyId, employeeId, scheduleDates)
        .then(
          (definitions) =>
            new Map(
              scheduleDates.map((date, index) => [date, definitions[index]]),
            ),
        );
      const definitions = await definitionsPromise;
      return definitions.get(scheduleDate) ?? null;
    };
    const schedules: ResolvedAttendanceSchedule[] = [];
    for (
      let offset = 0;
      offset < scheduleDates.length;
      offset += SCHEDULE_RANGE_RESOLUTION_CONCURRENCY
    ) {
      const dateBatch = scheduleDates.slice(
        offset,
        offset + SCHEDULE_RANGE_RESOLUTION_CONCURRENCY,
      );
      schedules.push(
        ...(await Promise.all(
          dateBatch.map((scheduleDate) =>
            this.resolveForDate(
              companyId,
              employeeId,
              scheduleDate,
              preferredTimezone,
              context,
            ),
          ),
        )),
      );
    }
    return schedules;
  }

  private async createSharedContext(
    companyId: number,
    employeeId: number,
    preferredTimezone?: string,
  ): Promise<AttendanceScheduleRangeContext> {
    const employee = await this.findEmployee(companyId, employeeId);
    const [globalConfig, defaultDeviceTimezone] = await Promise.all([
      this.resolveGlobalConfiguration(companyId, employeeId),
      preferredTimezone
        ? Promise.resolve(null)
        : this.resolveDefaultDeviceTimezone(companyId),
    ]);
    return {
      branchId: employee?.primary_branch_id ?? null,
      globalConfig,
      fallbackTimezone: preferredTimezone || defaultDeviceTimezone || 'UTC',
    };
  }

  private async resolveFromPublishedSchedule(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    timezone: string,
    branchId: number | null,
    globalConfig: GlobalAttendanceConfiguration,
    publishedScheduleForDate?: (
      scheduleDate: string,
    ) => EmployeeWorkSchedule | null,
  ): Promise<ResolvedAttendanceSchedule | null> {
    const schedule = publishedScheduleForDate
      ? publishedScheduleForDate(scheduleDate)
      : await this.employeeWorkScheduleRepository.findOne({
          where: { companyId, employeeId, scheduleDate, status: 'PUBLISHED' },
        });
    if (!schedule) return null;
    const holiday = await this.resolveHoliday(
      companyId,
      branchId,
      scheduleDate,
    );
    if (schedule.isOffDay)
      return this.buildResolvedWithoutShift({
        employeeId,
        scheduleDate,
        source: 'PUBLISHED_EMPLOYEE_SCHEDULE',
        timezone,
        shiftId: null,
        timetableId: schedule.timetableId,
        branchId,
        isOffDay: true,
        holidayId: holiday?.id ?? null,
        globalConfig,
      });
    if (!schedule.shiftId) return null;
    const resolved = await this.resolveWithShift(
      companyId,
      employeeId,
      scheduleDate,
      schedule.shiftId,
      timezone,
      'PUBLISHED_EMPLOYEE_SCHEDULE',
      branchId,
      globalConfig,
    );
    resolved.timetableId = schedule.timetableId;
    resolved.isHoliday = !!holiday;
    resolved.holidayId = holiday?.id ?? null;
    return resolved;
  }

  private async resolveFromShiftSchedule(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    fallbackTimezone: string,
    branchId: number | null,
    globalConfig: GlobalAttendanceConfiguration,
    shiftScheduleForDate?: (scheduleDate: string) => ShiftSchedule | null,
  ): Promise<ResolvedAttendanceSchedule | null> {
    const schedule = shiftScheduleForDate
      ? shiftScheduleForDate(scheduleDate)
      : await this.shiftScheduleRepository
          .createQueryBuilder('schedule')
          .where('schedule.company_id = :companyId', { companyId })
          .andWhere('schedule.employee_id = :employeeId', { employeeId })
          .andWhere('schedule.effective_from <= :scheduleDate', {
            scheduleDate,
          })
          .andWhere(
            '(schedule.effective_to IS NULL OR schedule.effective_to >= :scheduleDate)',
            { scheduleDate },
          )
          .orderBy('schedule.effectiveFrom', 'DESC')
          .addOrderBy('schedule.scheduleDate', 'DESC')
          .addOrderBy('schedule.updatedAt', 'DESC')
          .getOne();
    if (!schedule) return null;

    const holidayId =
      schedule.holidayId ??
      (await this.resolveHoliday(companyId, branchId, scheduleDate))?.id ??
      null;

    if (schedule.isOffDay) {
      return this.buildResolvedWithoutShift({
        employeeId,
        scheduleDate,
        source: 'SHIFT_SCHEDULE',
        timezone: fallbackTimezone,
        shiftId: null,
        timetableId: null,
        branchId,
        isOffDay: true,
        holidayId,
        globalConfig,
      });
    }

    const shiftId = schedule.overrideShiftId ?? schedule.shiftId;
    if (!shiftId) {
      return this.buildResolvedWithoutShift({
        employeeId,
        scheduleDate,
        source: 'SHIFT_SCHEDULE',
        timezone: fallbackTimezone,
        shiftId: null,
        timetableId: null,
        branchId,
        isOffDay: false,
        holidayId,
        globalConfig,
      });
    }

    const base = await this.resolveWithShift(
      companyId,
      employeeId,
      scheduleDate,
      shiftId,
      fallbackTimezone,
      'SHIFT_SCHEDULE',
      branchId,
      globalConfig,
    );

    base.holidayId = holidayId;
    base.isHoliday = !!holidayId;
    return base;
  }

  private async resolveFromShiftAssignment(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    fallbackTimezone: string,
    branchId: number | null,
    globalConfig: GlobalAttendanceConfiguration,
    shiftAssignmentForDate?: (scheduleDate: string) => ShiftAssignment | null,
  ): Promise<ResolvedAttendanceSchedule | null> {
    const assignment = shiftAssignmentForDate
      ? shiftAssignmentForDate(scheduleDate)
      : await this.shiftAssignmentRepository
          .createQueryBuilder('assignment')
          .where('assignment.company_id = :companyId', { companyId })
          .andWhere('assignment.employee_id = :employeeId', { employeeId })
          .andWhere('assignment.status = :status', {
            status: ShiftAssignmentStatusEnum.ACTIVE,
          })
          .andWhere('assignment.effective_from <= :scheduleDate', {
            scheduleDate,
          })
          .andWhere(
            '(assignment.effective_to IS NULL OR assignment.effective_to >= :scheduleDate)',
            {
              scheduleDate,
            },
          )
          .orderBy('assignment.isPrimary', 'DESC')
          .addOrderBy('assignment.effectiveFrom', 'DESC')
          .getOne();

    if (!assignment) return null;

    let resolvedShiftId = assignment.shiftId;
    let isOffDay = false;
    if (assignment.rotationGroupId) {
      const rotationGroup = await this.shiftRotationGroupRepository.findOne({
        where: { id: assignment.rotationGroupId, companyId },
      });
      if (rotationGroup && rotationGroup.cycleDays > 0) {
        const dayIndex = this.computeCycleDayIndex(
          assignment.effectiveFrom,
          scheduleDate,
          rotationGroup.cycleDays,
        );
        const rotationRule = await this.shiftRotationRuleRepository.findOne({
          where: { rotationGroupId: rotationGroup.id, dayIndex },
        });
        if (rotationRule) {
          isOffDay = rotationRule.isOffDay;
          if (rotationRule.shiftId) {
            resolvedShiftId = rotationRule.shiftId;
          } else if (rotationRule.isOffDay) {
            resolvedShiftId = 0;
          }
        }
      }
    }

    const holiday = await this.resolveHoliday(
      companyId,
      branchId,
      scheduleDate,
    );

    if (isOffDay || !resolvedShiftId) {
      return this.buildResolvedWithoutShift({
        employeeId,
        scheduleDate,
        source: 'SHIFT_ASSIGNMENT',
        timezone: fallbackTimezone,
        shiftId: null,
        timetableId: null,
        branchId,
        isOffDay,
        holidayId: holiday?.id ?? null,
        globalConfig,
      });
    }

    const base = await this.resolveWithShift(
      companyId,
      employeeId,
      scheduleDate,
      resolvedShiftId,
      fallbackTimezone,
      'SHIFT_ASSIGNMENT',
      branchId,
      globalConfig,
    );

    base.isHoliday = !!holiday;
    base.holidayId = holiday?.id ?? null;
    return base;
  }

  private async resolveFromEmployeeTimetableDefinition(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    fallbackTimezone: string,
    branchId: number | null,
    globalConfig: GlobalAttendanceConfiguration,
    timetableDefinitionForDate?: (
      scheduleDate: string,
    ) => Promise<TimetableScheduleDefinition | null>,
  ): Promise<ResolvedAttendanceSchedule | null> {
    const definition = timetableDefinitionForDate
      ? await timetableDefinitionForDate(scheduleDate)
      : await this.timetableScheduleGenerationService.buildScheduleDefinition(
          companyId,
          employeeId,
          scheduleDate,
        );
    if (!definition) {
      return null;
    }

    return this.resolveResolvedTimetableDefinition(
      companyId,
      employeeId,
      scheduleDate,
      fallbackTimezone,
      definition,
      globalConfig,
    );
  }

  private async resolveResolvedTimetableDefinition(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    fallbackTimezone: string,
    definition: TimetableScheduleDefinition,
    globalConfig: GlobalAttendanceConfiguration,
    branchIdFallback?: number | null,
  ): Promise<ResolvedAttendanceSchedule> {
    const timezone = definition.timezone || fallbackTimezone;
    const timetable = await this.timetableRepository.findOne({
      where: { id: definition.timetableId, companyId },
    });

    const base = !definition.shiftId
      ? this.resolveTimetableOnlyDefinition(
          employeeId,
          scheduleDate,
          timezone,
          definition,
          timetable,
          globalConfig,
        )
      : await this.resolveWithShift(
          companyId,
          employeeId,
          scheduleDate,
          definition.shiftId,
          timezone,
          definition.assignmentSource,
          definition.branchId ?? branchIdFallback ?? null,
          globalConfig,
        );

    base.timetableId = definition.timetableId;
    base.isHoliday = !!definition.holidayId;
    base.holidayId = definition.holidayId;
    base.isOffDay = definition.isOffDay;
    if (definition.minimumWorkMinutes)
      base.fullDayWorkMinutes = definition.minimumWorkMinutes;
    if (
      !definition.isOffDay &&
      definition.flexibleStartFrom &&
      definition.flexibleStartTo &&
      definition.flexibleStartFrom <= definition.flexibleStartTo
    ) {
      base.flexibleStartFrom = this.buildDateWithTime(
        scheduleDate,
        definition.flexibleStartFrom,
        timezone,
      );
      base.flexibleStartTo = this.buildDateWithTime(
        scheduleDate,
        definition.flexibleStartTo,
        timezone,
      );
    }
    return base;
  }

  private resolveTimetableOnlyDefinition(
    employeeId: number,
    scheduleDate: string,
    timezone: string,
    definition: TimetableScheduleDefinition,
    timetable: Timetable | null,
    globalConfig: GlobalAttendanceConfiguration,
  ): ResolvedAttendanceSchedule {
    const scheduleStartAt =
      !definition.isOffDay &&
      definition.expectedCheckInTime &&
      definition.expectedCheckOutTime
        ? this.buildDateWithTime(
            scheduleDate,
            definition.expectedCheckInTime,
            timezone,
          )
        : null;
    const scheduleEndAt =
      !definition.isOffDay &&
      definition.expectedCheckInTime &&
      definition.expectedCheckOutTime
        ? this.buildDateWithTime(
            scheduleDate,
            definition.expectedCheckOutTime,
            timezone,
            definition.expectedCheckOutTime <= definition.expectedCheckInTime,
          )
        : null;

    return this.buildResolvedWithoutShift({
      employeeId,
      scheduleDate,
      source: definition.assignmentSource,
      timezone,
      shiftId: null,
      timetableId: definition.timetableId,
      branchId: definition.branchId,
      isOffDay: definition.isOffDay,
      holidayId: definition.holidayId,
      globalConfig,
      scheduleStartAt,
      scheduleEndAt,
      lateAfterMinutes:
        timetable?.lateAfterMinutes ?? globalConfig.lateAfterMinutes,
      halfDayAfterMinutes:
        timetable?.halfDayAfterMinutes ?? globalConfig.halfDayAfterMinutes,
      absentAfterMinutes:
        timetable?.absentAfterMinutes ?? globalConfig.absentAfterMinutes,
      allowEarlyCheckin:
        timetable?.allowEarlyCheckin ?? globalConfig.allowEarlyCheckin,
      allowLateCheckout:
        timetable?.allowLateCheckout ?? globalConfig.allowLateCheckout,
      autoAbsentIfNoCheckin:
        timetable?.autoAbsentIfNoCheckin ?? globalConfig.autoAbsentIfNoCheckin,
      allowOvertime: definition.overtimeAllowed ?? globalConfig.allowOvertime,
      overtimeStartAfterMinutes: globalConfig.overtimeStartAfterMinutes,
      maxOvertimeMinutes: capOvertimeMinutes(
        timetable?.maxOvertimeMinutes,
        globalConfig.maxOvertimeMinutes,
      ),
      overtimeRequiresApproval: globalConfig.overtimeRequiresApproval,
    });
  }

  private async resolveWithShift(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    shiftId: number,
    timezone: string,
    source: string,
    branchId: number | null,
    globalConfig: GlobalAttendanceConfiguration,
  ): Promise<ResolvedAttendanceSchedule> {
    const shift = await this.shiftRepository.findOne({
      where: { id: shiftId, companyId },
    });
    const holiday = await this.resolveHoliday(
      companyId,
      branchId,
      scheduleDate,
    );

    if (!shift) {
      return {
        employeeId,
        scheduleDate,
        source,
        timezone,
        shiftId,
        timetableId: null,
        branchId,
        isOffDay: false,
        isHoliday: !!holiday,
        allowRemoteAttendance: false,
        allowMobileAttendance: false,
        requireGeofence: false,
        holidayId: holiday?.id ?? null,
        scheduleStartAt: null,
        scheduleEndAt: null,
        lateAfterMinutes: globalConfig.lateAfterMinutes,
        halfDayAfterMinutes: globalConfig.halfDayAfterMinutes,
        absentAfterMinutes: globalConfig.absentAfterMinutes,
        graceInMinutes: globalConfig.graceInMinutes,
        graceOutMinutes: 0,
        earlyLeaveAfterMinutes: 0,
        allowEarlyCheckin: globalConfig.allowEarlyCheckin,
        allowLateCheckout: globalConfig.allowLateCheckout,
        autoAbsentIfNoCheckin: globalConfig.autoAbsentIfNoCheckin,
        allowOvertime: globalConfig.allowOvertime,
        overtimeStartAfterMinutes: globalConfig.overtimeStartAfterMinutes,
        maxOvertimeMinutes: globalConfig.maxOvertimeMinutes,
        maxOvertimeMinutesPerMonth: globalConfig.maxOvertimeMinutesPerMonth,
        overtimeRequiresApproval: globalConfig.overtimeRequiresApproval,
        requiresCheckout: true,
        ignoreMissingCheckoutIfHoursValid:
          globalConfig.ignoreMissingCheckoutIfHoursValid,
        roundingMode: globalConfig.roundingMode,
        maxMissingPunchAllowed: globalConfig.maxMissingPunchAllowed,
        holidayPolicyMode: globalConfig.holidayPolicyMode,
      };
    }

    const scheduleStartAt = this.buildDateWithTime(
      scheduleDate,
      shift.startTime,
      timezone,
    );
    const scheduleEndAt = this.buildDateWithTime(
      scheduleDate,
      shift.endTime,
      timezone,
      shift.crossesMidnight || shift.endTime <= shift.startTime,
    );

    return {
      employeeId,
      scheduleDate,
      source,
      timezone,
      shiftId: shift.id,
      timetableId: null,
      policyId: globalConfig.policyId,
      halfDayWorkMinutes: shift.halfDayMinutes,
      fullDayWorkMinutes: shift.minimumWorkMinutes,
      expectedWorkMinutes: shift.expectedWorkMinutes,
      punchWindows: {
        inBefore: shift.checkInBeforeMinutes,
        inAfter: shift.checkInAfterMinutes,
        outBefore: shift.checkOutBeforeMinutes,
        outAfter: shift.checkOutAfterMinutes,
      },
      branchId: shift.branchId ?? branchId,
      isOffDay: false,
      isHoliday: !!holiday,
      allowRemoteAttendance: shift.allowRemoteAttendance ?? false,
      allowMobileAttendance: shift.allowMobileAttendance ?? true,
      requireGeofence: shift.requireGeofence ?? false,
      holidayId: holiday?.id ?? null,
      scheduleStartAt,
      scheduleEndAt,
      lateAfterMinutes: shift.lateAfterMinutes ?? globalConfig.lateAfterMinutes,
      halfDayAfterMinutes:
        shift.halfDayAfterMinutes ?? globalConfig.halfDayAfterMinutes,
      absentAfterMinutes:
        shift.absentAfterMinutes ?? globalConfig.absentAfterMinutes,
      graceInMinutes: shift.graceInMinutes ?? globalConfig.graceInMinutes,
      graceOutMinutes: shift.graceOutMinutes ?? 0,
      earlyLeaveAfterMinutes: shift.earlyLeaveAfterMinutes ?? 0,
      allowEarlyCheckin:
        shift.allowEarlyCheckin ?? globalConfig.allowEarlyCheckin,
      allowLateCheckout:
        shift.allowLateCheckout ?? globalConfig.allowLateCheckout,
      autoAbsentIfNoCheckin:
        shift.autoMarkAbsent ?? globalConfig.autoAbsentIfNoCheckin,
      allowOvertime: shift.allowOvertime,
      overtimeStartAfterMinutes:
        shift.overtimeStartAfterMinutes ??
        globalConfig.overtimeStartAfterMinutes,
      maxOvertimeMinutes: capOvertimeMinutes(
        shift.maxOvertimeMinutes,
        globalConfig.maxOvertimeMinutes,
      ),
      maxOvertimeMinutesPerMonth: globalConfig.maxOvertimeMinutesPerMonth,
      overtimeRequiresApproval: requireOvertimeApproval(
        shift.overtimeRequiresApproval,
        globalConfig.overtimeRequiresApproval,
      ),
      requiresCheckout: shift.requiresCheckout,
      ignoreMissingCheckoutIfHoursValid:
        globalConfig.ignoreMissingCheckoutIfHoursValid,
      roundingMode: globalConfig.roundingMode,
      maxMissingPunchAllowed: globalConfig.maxMissingPunchAllowed,
      holidayPolicyMode: globalConfig.holidayPolicyMode,
    };
  }

  private buildResolvedWithoutShift(input: {
    employeeId: number;
    scheduleDate: string;
    source: string;
    timezone: string;
    shiftId: number | null;
    timetableId: number | null;
    branchId: number | null;
    isOffDay: boolean;
    holidayId: number | null;
    globalConfig: GlobalAttendanceConfiguration;
    scheduleStartAt?: Date | null;
    scheduleEndAt?: Date | null;
    lateAfterMinutes?: number;
    halfDayAfterMinutes?: number;
    absentAfterMinutes?: number;
    allowEarlyCheckin?: boolean;
    allowLateCheckout?: boolean;
    autoAbsentIfNoCheckin?: boolean;
    allowOvertime?: boolean;
    overtimeStartAfterMinutes?: number;
    maxOvertimeMinutes?: number;
    overtimeRequiresApproval?: boolean;
    requiresCheckout?: boolean;
  }): ResolvedAttendanceSchedule {
    return {
      employeeId: input.employeeId,
      policyId: input.globalConfig.policyId,
      scheduleDate: input.scheduleDate,
      source: input.source,
      timezone: input.timezone,
      shiftId: input.shiftId,
      timetableId: input.timetableId,
      branchId: input.branchId,
      isOffDay: input.isOffDay,
      isHoliday: !!input.holidayId,
      allowRemoteAttendance: false,
      allowMobileAttendance: false,
      requireGeofence: false,
      holidayId: input.holidayId,
      scheduleStartAt: input.scheduleStartAt ?? null,
      scheduleEndAt: input.scheduleEndAt ?? null,
      lateAfterMinutes:
        input.lateAfterMinutes ?? input.globalConfig.lateAfterMinutes,
      halfDayAfterMinutes:
        input.halfDayAfterMinutes ?? input.globalConfig.halfDayAfterMinutes,
      absentAfterMinutes:
        input.absentAfterMinutes ?? input.globalConfig.absentAfterMinutes,
      graceInMinutes: input.globalConfig.graceInMinutes,
      graceOutMinutes: 0,
      earlyLeaveAfterMinutes: 0,
      allowEarlyCheckin:
        input.allowEarlyCheckin ?? input.globalConfig.allowEarlyCheckin,
      allowLateCheckout:
        input.allowLateCheckout ?? input.globalConfig.allowLateCheckout,
      autoAbsentIfNoCheckin:
        input.autoAbsentIfNoCheckin ?? input.globalConfig.autoAbsentIfNoCheckin,
      allowOvertime: input.allowOvertime ?? input.globalConfig.allowOvertime,
      overtimeStartAfterMinutes:
        input.overtimeStartAfterMinutes ??
        input.globalConfig.overtimeStartAfterMinutes,
      maxOvertimeMinutes: capOvertimeMinutes(
        input.maxOvertimeMinutes,
        input.globalConfig.maxOvertimeMinutes,
      ),
      maxOvertimeMinutesPerMonth: input.globalConfig.maxOvertimeMinutesPerMonth,
      overtimeRequiresApproval: requireOvertimeApproval(
        input.overtimeRequiresApproval,
        input.globalConfig.overtimeRequiresApproval,
      ),
      requiresCheckout: input.requiresCheckout ?? true,
      ignoreMissingCheckoutIfHoursValid:
        input.globalConfig.ignoreMissingCheckoutIfHoursValid,
      roundingMode: input.globalConfig.roundingMode,
      maxMissingPunchAllowed: input.globalConfig.maxMissingPunchAllowed,
      holidayPolicyMode: input.globalConfig.holidayPolicyMode,
    };
  }

  private async resolveGlobalConfiguration(
    companyId: number,
    employeeId?: number,
    assignedPolicyId?: number,
  ): Promise<GlobalAttendanceConfiguration> {
    const policy = assignedPolicyId
      ? await this.attendanceCompanyConfigService.resolvePolicyForCompany(
          companyId,
          assignedPolicyId,
        )
      : await this.attendanceCompanyConfigService.resolveRuntimeDefaults(
          companyId,
          employeeId,
        );

    return {
      policyId: policy?.id,
      absentAfterMinutes: policy?.absent_after_minutes ?? 0,
      allowEarlyCheckin: policy?.allow_early_checkin ?? true,
      allowLateCheckout: policy?.allow_late_checkout ?? true,
      allowOvertime:
        (policy?.max_overtime_minutes_per_day ?? 0) > 0 ||
        (policy?.overtime_start_after_minutes ?? 0) > 0,
      autoAbsentIfNoCheckin: policy?.auto_absent_if_no_checkin ?? true,
      autoMarkWeekendAsOff: policy?.auto_mark_weekend_as_off ?? false,
      graceInMinutes: policy?.grace_period_minutes ?? 0,
      halfDayAfterMinutes: policy?.half_day_after_minutes ?? 0,
      ignoreMissingCheckoutIfHoursValid:
        policy?.ignore_missing_checkout_if_hours_valid ?? false,
      lateAfterMinutes: policy?.late_after_minutes ?? 0,
      maxOvertimeMinutes: policy?.max_overtime_minutes_per_day ?? 0,
      maxOvertimeMinutesPerMonth: policy?.max_overtime_minutes_per_month ?? 0,
      overtimeRequiresApproval:
        policy?.overtime_requires_approval ??
        policy?.requires_manager_approval_for_overtime ??
        false,
      overtimeStartAfterMinutes: policy?.overtime_start_after_minutes ?? 0,
      roundingMode: policy?.rounding_mode ?? AttendanceRoundingModeEnum.NEAREST,
      maxMissingPunchAllowed: policy?.max_missing_punch_allowed ?? 0,
      holidayPolicyMode:
        policy?.holiday_policy_mode ?? AttendanceHolidayPolicyModeEnum.OFF,
      weekendDayIndexes: this.parseWeekendDays(policy?.weekend_days),
    };
  }

  private async resolveHoliday(
    companyId: number,
    branchId: number | null,
    scheduleDate: string,
  ): Promise<AttendanceHoliday | null> {
    const [, month, day] = scheduleDate.split('-');
    const monthDay = `${month}-${day}`;
    const qb = this.holidayRepository
      .createQueryBuilder('holiday')
      .where('holiday.company_id = :companyId', { companyId })
      .andWhere(
        "(holiday.date = :scheduleDate OR (holiday.is_recurring = :isRecurring AND TO_CHAR(holiday.date, 'MM-DD') = :monthDay))",
        {
          scheduleDate,
          isRecurring: true,
          monthDay,
        },
      );

    if (branchId === null) {
      qb.andWhere('holiday.branch_id IS NULL');
    } else {
      qb.andWhere(
        '(holiday.branch_id = :branchId OR holiday.branch_id IS NULL)',
        { branchId },
      );
    }

    return qb
      .orderBy('CASE WHEN holiday.branch_id IS NULL THEN 1 ELSE 0 END', 'ASC')
      .addOrderBy(
        'CASE WHEN holiday.date = :scheduleDate THEN 0 ELSE 1 END',
        'ASC',
      )
      .addOrderBy('holiday.branchId', 'DESC')
      .setParameter('scheduleDate', scheduleDate)
      .getOne();
  }

  private async resolveDefaultDeviceTimezone(
    companyId: number,
  ): Promise<string | null> {
    const device = await this.deviceRepository.findOne({
      where: { companyId, status: AttendanceDeviceStatusEnum.ACTIVE },
      order: { updatedAt: 'DESC' },
    });

    return device?.timezone || null;
  }

  private async findEmployee(
    companyId: number,
    employeeId: number,
  ): Promise<Employee | null> {
    return this.employeeRepository
      .createQueryBuilder('employee')
      .innerJoin('employee.company_user', 'companyUser')
      .where('employee.id = :employeeId', { employeeId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .getOne();
  }

  private computeCycleDayIndex(
    startDate: string,
    targetDate: string,
    cycleDays: number,
  ): number {
    const start = new Date(`${startDate}T00:00:00Z`);
    const target = new Date(`${targetDate}T00:00:00Z`);
    const diff = Math.max(
      0,
      Math.floor((target.getTime() - start.getTime()) / 86400000),
    );
    return (diff % cycleDays) + 1;
  }

  private buildDateWithTime(
    date: string,
    time: string,
    timezone: string,
    nextDay = false,
  ): Date {
    const datePart = nextDay ? this.addDays(date, 1) : date;
    const offset = this.resolveOffsetForDate(timezone, datePart);
    return new Date(`${datePart}T${time}${offset}`);
  }

  private addDays(date: string, days: number): string {
    return addDaysToDateOnly(date, days);
  }

  private getDayOfWeek(date: string): number {
    return new Date(`${date}T00:00:00Z`).getUTCDay();
  }

  private parseWeekendDays(value?: string | null): Set<number> {
    const dayMap: Record<string, number> = {
      SUN: 0,
      MON: 1,
      TUE: 2,
      WED: 3,
      THU: 4,
      FRI: 5,
      SAT: 6,
    };

    return new Set(
      String(value ?? '')
        .split(',')
        .map((item) => dayMap[item.trim().toUpperCase()])
        .filter((item): item is number => Number.isInteger(item)),
    );
  }

  private resolveOffsetForDate(timezone: string, date: string): string {
    try {
      const probe = new Date(`${date}T12:00:00Z`);
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        timeZoneName: 'shortOffset',
        hour: '2-digit',
      }).formatToParts(probe);
      const zonePart =
        parts.find((part) => part.type === 'timeZoneName')?.value ||
        'GMT+00:00';
      const normalized = zonePart.replace('GMT', '').trim() || '+00:00';
      const match = normalized.match(/^([+-])(\d{1,2})(?::?(\d{2}))?$/);
      if (!match) return '+00:00';
      const sign = match[1];
      const hours = match[2].padStart(2, '0');
      const minutes = (match[3] || '00').padStart(2, '0');
      return `${sign}${hours}:${minutes}`;
    } catch {
      return '+00:00';
    }
  }
}
