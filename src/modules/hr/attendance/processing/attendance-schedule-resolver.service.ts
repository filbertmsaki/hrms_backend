import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, IsNull, Repository } from 'typeorm';
import { AttendanceHoliday } from '../holidays/entities/holiday.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { AttendanceDevice } from '../../../access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../../../access-control/attendance-devices/enums/attendance-device-status.enum';
import { ShiftAssignmentStatusEnum } from '../shift/shift-assignments/enums/shift-assignment-status.enum';
import { ShiftAssignment } from '../shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftRotationGroup } from '../shift/shift-rotation-groups/entities/shift-rotation-group.entity';
import { ShiftRotationRule } from '../shift/shift-rotation-rules/entities/shift-rotation-rule.entity';
import { Shift } from '../shift/shifts/entities/shift.entity';
import { ShiftStatusEnum } from '../shift/shifts/enums/shift-status.enum';
import {
  resolveShiftWorkingIntervals,
  unpaidBreakMinutesForShift,
} from '../shift/shifts/shift-working-intervals';
import { Timetable } from '../timetable/timetables/entities/timetable.entity';
import { addDaysToDateOnly, attendanceWallTime } from '../../shared/hr.utils';
import {
  ResolvedAttendanceSchedule,
  WorkingShiftSession,
} from './entities/resolved-attendance-schedule.type';
import { AttendanceDailySummary } from './entities/attendance-daily-summary.entity';
import {
  EmployeeDailySchedule,
  withFinalizedSchedule,
} from './entities/employee-daily-schedule.type';
import { AttendanceHolidayPolicyModeEnum } from '../policies/enums/attendance-holiday-policy-mode.enum';
import { AttendanceRoundingModeEnum } from '../policies/enums/attendance-rounding-mode.enum';
import {
  TimetableScheduleDefinition,
  TimetableScheduleGenerationService,
} from './timetable-schedule-generation.service';
import { AttendanceCompanyConfigService } from '../shared/attendance-company-config.service';
import {
  AttendanceScopeAssignmentsService,
  ScopedAssignment,
} from './attendance-scope-assignments.service';
import { WorkforceConfigurationVersionsService } from './workforce-configuration-versions.service';
import {
  WorkforceOverride,
  WorkforceOverridesService,
} from './workforce-overrides.service';
import {
  WorkforceDayAssignment,
  WorkforceOrganizationService,
} from './workforce-organization.service';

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
  policyVersionId?: string;
  absentAfterMinutes: number;
  noShowGraceMinutes: number;
  missingCheckoutGraceMinutes: number | null;
  autoCalculateAttendance: boolean;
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
  hireDate: string | null;
  exitDate: string | null;
  globalConfig: GlobalAttendanceConfiguration;
  fallbackTimezone: string;
  overrideForDate?: (scheduleDate: string) => WorkforceOverride | undefined;
  finalizedScheduleForDate?: (
    scheduleDate: string,
  ) => EmployeeDailySchedule | null | undefined;
  dayAssignmentsForDate?: (date: string) => WorkforceDayAssignment[];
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
    private readonly overrides: WorkforceOverridesService,
    @Optional()
    private readonly scopeAssignments?: AttendanceScopeAssignmentsService,
    @Optional()
    private readonly versions?: WorkforceConfigurationVersionsService,
    @Optional()
    private readonly organization?: WorkforceOrganizationService,
    @Optional()
    @InjectRepository(AttendanceDailySummary)
    private readonly summaryRepository?: Repository<AttendanceDailySummary>,
  ) {}

  async resolveForDate(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    preferredTimezone?: string,
    sharedContext?: AttendanceScheduleRangeContext,
  ): Promise<ResolvedAttendanceSchedule> {
    const finalized = sharedContext?.finalizedScheduleForDate
      ? sharedContext.finalizedScheduleForDate(scheduleDate)
      : (
          await this.summaryRepository?.findOne({
            select: { scheduleSnapshot: true },
            where: {
              companyId,
              employeeId,
              attendanceDate: scheduleDate,
              finalizedAt: Not(IsNull()),
            },
          })
        )?.scheduleSnapshot;
    const current = await this.resolveCurrentForDate(
      companyId,
      employeeId,
      scheduleDate,
      preferredTimezone,
      sharedContext,
    );
    if (finalized?.source) return withFinalizedSchedule(current, finalized);
    const assignments = sharedContext?.dayAssignmentsForDate
      ? sharedContext.dayAssignmentsForDate(scheduleDate)
      : ((await this.organization?.dayAssignments(
          companyId,
          employeeId,
          scheduleDate,
        )) ?? []);
    return this.applyDayAssignments(companyId, current, assignments);
  }

  async previewAdditionalShift(
    companyId: number,
    employeeId: number,
    date: string,
    shiftId: number,
  ) {
    const [base, assignments] = await Promise.all([
      this.resolveCurrentForDate(companyId, employeeId, date),
      this.organization?.dayAssignments(companyId, employeeId, date) ?? [],
    ]);
    const proposed = await this.applyDayAssignments(companyId, base, [
      ...assignments,
      {
        id: 0,
        date,
        kind: 'SHIFT',
        shift_id: shiftId,
        starts_at: null,
        ends_at: null,
        reason: '',
      },
    ]);
    if (proposed.source !== 'MULTIPLE_SHIFTS') return proposed;
    const adjacent = await this.resolveForDateRange(companyId, employeeId, [
      addDaysToDateOnly(date, -1),
      addDaysToDateOnly(date, 1),
    ]);
    const extra = proposed.shiftSessions?.find(
      (session) => session.shiftId === shiftId,
    );
    if (
      extra &&
      adjacent.some(
        (schedule) =>
          !schedule.isOffDay &&
          schedule.scheduleStartAt &&
          schedule.scheduleEndAt &&
          (
            schedule.shiftSessions ?? [
              {
                startAt: schedule.scheduleStartAt,
                endAt: schedule.scheduleEndAt,
              },
            ]
          ).some(
            (session) =>
              extra.startAt < session.endAt && session.startAt < extra.endAt,
          ),
      )
    ) {
      return {
        ...proposed,
        source: 'NONE',
        remarks:
          'The additional shift overlaps a shift on an adjacent work date.',
      };
    }
    return proposed;
  }

  async dailyPlans(
    companyId: number,
    employeeId: number,
    from: string,
    through: string,
  ): Promise<Array<{ date: string; snapshot: EmployeeDailySchedule }>> {
    return (
      this.organization?.dailyPlans(companyId, employeeId, from, through) ?? []
    );
  }

  private async applyDayAssignments(
    companyId: number,
    current: ResolvedAttendanceSchedule,
    assignments: WorkforceDayAssignment[],
  ): Promise<ResolvedAttendanceSchedule> {
    if (current.source === 'OUTSIDE_EMPLOYMENT') return current;
    const availability = assignments.flatMap((item) =>
      item.kind === 'SHIFT' || !item.starts_at || !item.ends_at
        ? []
        : [
            {
              kind: item.kind,
              startAt: item.starts_at,
              endAt: item.ends_at,
            },
          ],
    );
    const added = assignments.filter((item) => item.kind === 'SHIFT');
    if (!added.length || (current.isOffDay && current.overrideId)) {
      return availability.length ? { ...current, availability } : current;
    }
    const { employeeId, scheduleDate, timezone, branchId } = current;
    const config = await this.resolveGlobalConfiguration(
      companyId,
      employeeId,
      current.policyId,
      scheduleDate,
    );
    const resolved = await Promise.all(
      added.map(({ shift_id }) =>
        this.resolveWithShift(
          companyId,
          employeeId,
          scheduleDate,
          shift_id!,
          timezone,
          'ADDITIONAL_SHIFT',
          branchId,
          config,
        ),
      ),
    );
    if (current.scheduleStartAt && current.scheduleEndAt)
      resolved.push(current);
    if (
      resolved.some(
        (schedule) => !schedule.scheduleStartAt || !schedule.scheduleEndAt,
      )
    ) {
      return {
        ...current,
        source: 'NONE',
        remarks: 'An assigned shift has no usable configuration for this date.',
        scheduleStartAt: null,
        scheduleEndAt: null,
      };
    }
    resolved.sort(
      (a, b) => a.scheduleStartAt!.getTime() - b.scheduleStartAt!.getTime(),
    );
    const sessions: WorkingShiftSession[] = resolved.map((schedule) => {
      const startAt = schedule.scheduleStartAt!;
      const endAt = schedule.scheduleEndAt!;
      return {
        startAt,
        endAt,
        shiftId: schedule.shiftId,
        shiftVersionId: schedule.shiftVersionId,
        workingIntervals: schedule.workingIntervals ?? [{ startAt, endAt }],
        expectedMinutes:
          schedule.expectedWorkMinutes ??
          Math.floor((endAt.getTime() - startAt.getTime()) / 60_000),
        unpaidBreakMinutes: schedule.unpaidBreakMinutes,
        night: schedule.isNightShift === true,
        punchWindows: schedule.punchWindows,
      };
    });
    if (
      sessions.some(
        (session, index) =>
          index > 0 && session.startAt < sessions[index - 1].endAt,
      )
    ) {
      return {
        ...current,
        source: 'NONE',
        remarks: 'The independently assigned shifts overlap on this date.',
        scheduleStartAt: null,
        scheduleEndAt: null,
      };
    }
    const first = resolved[0];
    const last = resolved.at(-1)!;
    const minutes = sessions.reduce(
      (sum, session) => sum + session.expectedMinutes,
      0,
    );
    return {
      ...current,
      source: 'MULTIPLE_SHIFTS',
      shiftId: current.shiftId ?? first.shiftId,
      shiftVersionId: current.shiftVersionId ?? first.shiftVersionId,
      isOffDay: false,
      worksOnRestDay: current.isOffDay && !current.isHoliday,
      isHoliday: current.isHoliday || first.isHoliday,
      holidayId: current.holidayId ?? first.holidayId,
      allowMobileAttendance: resolved.every(
        (schedule) => schedule.allowMobileAttendance !== false,
      ),
      allowRemoteAttendance: resolved.every(
        (schedule) => schedule.allowRemoteAttendance,
      ),
      requireGeofence: resolved.some((schedule) => schedule.requireGeofence),
      requiresCheckout: resolved.some((schedule) => schedule.requiresCheckout),
      allowOvertime: resolved.every((schedule) => schedule.allowOvertime),
      overtimeRequiresApproval: resolved.some(
        (schedule) => schedule.overtimeRequiresApproval,
      ),
      maxOvertimeMinutes: resolved.reduce(
        (limit, schedule) =>
          capOvertimeMinutes(schedule.maxOvertimeMinutes, limit),
        0,
      ),
      scheduleStartAt: first.scheduleStartAt,
      scheduleEndAt: last.scheduleEndAt,
      flexibleStartFrom: undefined,
      flexibleStartTo: undefined,
      workingIntervals: sessions.flatMap((session) => session.workingIntervals),
      shiftSessions: sessions,
      availability,
      unpaidBreakMinutes: resolved.reduce(
        (sum, schedule) => sum + (schedule.unpaidBreakMinutes ?? 0),
        0,
      ),
      expectedWorkMinutes: minutes,
      fullDayWorkMinutes: resolved.reduce(
        (sum, schedule) =>
          sum +
          (schedule.fullDayWorkMinutes ?? schedule.expectedWorkMinutes ?? 0),
        0,
      ),
      halfDayWorkMinutes: Math.floor(minutes / 2),
      lateAfterMinutes: first.lateAfterMinutes,
      graceInMinutes: first.graceInMinutes,
      graceOutMinutes: last.graceOutMinutes,
      earlyLeaveAfterMinutes: last.earlyLeaveAfterMinutes,
    };
  }

  private async resolveCurrentForDate(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    preferredTimezone?: string,
    sharedContext?: AttendanceScheduleRangeContext,
  ): Promise<ResolvedAttendanceSchedule> {
    const context =
      sharedContext ??
      (await this.createSharedContext(
        companyId,
        employeeId,
        preferredTimezone,
      ));
    const { fallbackTimezone } = context;
    const [organization, employment] = await Promise.all([
      this.organization?.find(companyId, employeeId, scheduleDate),
      this.organization?.employmentAt(companyId, employeeId, scheduleDate),
    ]);
    const branchId = organization ? organization.branch_id : context.branchId;
    const hireDate = employment ? employment.hire_date : context.hireDate;
    const exitDate = employment ? employment.exit_date : context.exitDate;
    if (
      (employment && employment.employment_status !== 'active' && !exitDate) ||
      (hireDate && scheduleDate < hireDate) ||
      (exitDate && scheduleDate > exitDate)
    ) {
      return this.buildResolvedWithoutShift({
        employeeId,
        scheduleDate,
        source: 'OUTSIDE_EMPLOYMENT',
        timezone: fallbackTimezone,
        shiftId: null,
        timetableId: null,
        branchId,
        isOffDay: true,
        holidayId: null,
        globalConfig: context.globalConfig,
      });
    }
    const scope = await this.scopeAssignments?.resolve(
      companyId,
      employeeId,
      scheduleDate,
    );
    const assignedPolicyId = scope?.policyConflict
      ? undefined
      : (scope?.policy?.policy_id ?? undefined);
    const globalConfig =
      assignedPolicyId || this.versions
        ? await this.resolveGlobalConfiguration(
            companyId,
            employeeId,
            assignedPolicyId,
            scheduleDate,
          )
        : context.globalConfig;

    const scopedConfigurationIssue = (remarks: string) => ({
      ...this.buildResolvedWithoutShift({
        employeeId,
        scheduleDate,
        source: 'NONE',
        timezone: fallbackTimezone,
        shiftId: null,
        timetableId: null,
        branchId,
        isOffDay: false,
        holidayId: null,
        globalConfig,
      }),
      remarks,
    });
    if (scope?.policyConflict) {
      return scopedConfigurationIssue(
        'Multiple attendance policies apply at the same assignment priority.',
      );
    }
    const resolveScoped = (assignment: ScopedAssignment) =>
      this.resolveScopedSchedule(
        companyId,
        employeeId,
        scheduleDate,
        fallbackTimezone,
        branchId,
        assignment,
        globalConfig,
      );

    const override = context.overrideForDate
      ? context.overrideForDate(scheduleDate)
      : (
          await this.overrides.listForRange(
            companyId,
            employeeId,
            scheduleDate,
            scheduleDate,
          )
        )[0];
    if (override) {
      return this.resolvePublishedOverride(
        companyId,
        employeeId,
        scheduleDate,
        fallbackTimezone,
        branchId,
        override,
        globalConfig,
      );
    }
    if (scope?.schedule) {
      if (scope.scheduleConflict)
        return scopedConfigurationIssue(
          'Multiple work schedules apply at the same assignment priority.',
        );
      return (
        (await resolveScoped(scope.schedule)) ??
        scopedConfigurationIssue(
          'The assigned work schedule has no configuration for this date.',
        )
      );
    }

    const fromShiftAssignment = this.scopeAssignments
      ? null
      : await this.resolveFromShiftAssignment(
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
        !!this.scopeAssignments,
      );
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
      policyVersionId: globalConfig.policyVersionId,
      noShowGraceMinutes: globalConfig.noShowGraceMinutes,
      missingCheckoutGraceMinutes: globalConfig.missingCheckoutGraceMinutes,
      autoCalculateAttendance: globalConfig.autoCalculateAttendance,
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

  private async resolveScopedSchedule(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    fallbackTimezone: string,
    branchId: number | null,
    assignment: ScopedAssignment,
    globalConfig: GlobalAttendanceConfiguration,
  ): Promise<ResolvedAttendanceSchedule | null> {
    const effectiveFrom = assignment.effective_from;
    const effectiveTo = assignment.effective_to;
    if (assignment.shift_id !== null) {
      if (assignment.origin === 'SHIFT_ASSIGNMENT') {
        return this.resolveFromShiftAssignment(
          companyId,
          employeeId,
          scheduleDate,
          fallbackTimezone,
          branchId,
          globalConfig,
          () => ({
            shiftId: assignment.shift_id!,
            effectiveFrom,
            effectiveTo,
            rotationGroupId: assignment.rotation_group_id ?? null,
          }),
        );
      }
      const source = `${assignment.scope_type}_SHIFT_ASSIGNMENT`;
      if (!assignment.working_days.includes(this.getDayOfWeek(scheduleDate))) {
        const holiday = await this.resolveHoliday(
          companyId,
          branchId,
          scheduleDate,
        );
        return {
          ...this.buildResolvedWithoutShift({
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
          }),
          effectiveFrom,
          effectiveTo,
          holidayName: holiday?.name,
        };
      }
      const schedule = await this.resolveWithShift(
        companyId,
        employeeId,
        scheduleDate,
        assignment.shift_id,
        fallbackTimezone,
        source,
        branchId,
        globalConfig,
      );
      return { ...schedule, effectiveFrom, effectiveTo };
    }
    if (assignment.timetable_id === null) return null;
    const definition =
      await this.timetableScheduleGenerationService.buildScopedScheduleDefinition(
        companyId,
        employeeId,
        assignment.timetable_id,
        scheduleDate,
        effectiveFrom,
        assignment.origin === 'EMPLOYEE_TIMETABLE'
          ? 'EMPLOYEE_TIMETABLE'
          : 'SCOPED_TIMETABLE',
      );
    if (!definition) return null;
    const schedule = await this.resolveResolvedTimetableDefinition(
      companyId,
      employeeId,
      scheduleDate,
      fallbackTimezone,
      definition,
      globalConfig,
      branchId,
    );
    return { ...schedule, effectiveFrom, effectiveTo };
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
    const [context, shiftAssignments, overrides, finalized, dayAssignments] =
      await Promise.all([
        this.createSharedContext(companyId, employeeId, preferredTimezone),
        this.scopeAssignments
          ? Promise.resolve([] as ShiftAssignment[])
          : this.shiftAssignmentRepository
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
        this.overrides.listForRange(companyId, employeeId, dateFrom, dateTo),
        this.summaryRepository?.find({
          select: { attendanceDate: true, scheduleSnapshot: true },
          where: {
            companyId,
            employeeId,
            attendanceDate: In(scheduleDates),
            finalizedAt: Not(IsNull()),
          },
        }),
        this.organization?.dayAssignments(
          companyId,
          employeeId,
          dateFrom,
          dateTo,
        ) ?? [],
      ]);
    const assignmentsByDate = new Map<string, WorkforceDayAssignment[]>();
    for (const assignment of dayAssignments) {
      const matching = assignmentsByDate.get(assignment.date) ?? [];
      matching.push(assignment);
      assignmentsByDate.set(assignment.date, matching);
    }
    context.dayAssignmentsForDate = (date) => assignmentsByDate.get(date) ?? [];
    const snapshots = new Map(
      finalized?.map((summary) => [
        summary.attendanceDate,
        summary.scheduleSnapshot,
      ]),
    );
    context.finalizedScheduleForDate = (date) => snapshots.get(date);
    if (overrides) {
      context.overrideForDate = (date) =>
        overrides.find(
          (override) =>
            override.effective_from <= date &&
            (!override.effective_to || override.effective_to >= date),
        );
    }
    context.shiftAssignmentForDate = (scheduleDate) =>
      shiftAssignments.find(
        (assignment) =>
          assignment.effectiveFrom <= scheduleDate &&
          (!assignment.effectiveTo || assignment.effectiveTo >= scheduleDate),
      ) ?? null;
    let definitionsPromise: Promise<
      Map<string, TimetableScheduleDefinition | null>
    > | null = null;
    if (!this.scopeAssignments)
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
    const configuredTimezone = employee?.company?.metadata?.timezone;
    const timezone =
      typeof configuredTimezone === 'string' ? configuredTimezone.trim() : '';
    const [globalConfig, defaultDeviceTimezone] = await Promise.all([
      this.resolveGlobalConfiguration(companyId, employeeId),
      timezone || preferredTimezone
        ? Promise.resolve(null)
        : this.resolveDefaultDeviceTimezone(companyId),
    ]);
    return {
      branchId: employee?.primary_branch_id ?? null,
      hireDate: employee?.hire_date ?? null,
      exitDate: employee?.exit_date ?? null,
      globalConfig,
      fallbackTimezone:
        timezone || preferredTimezone || defaultDeviceTimezone || 'UTC',
    };
  }

  private async resolvePublishedOverride(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    timezone: string,
    branchId: number | null,
    override: WorkforceOverride,
    globalConfig: GlobalAttendanceConfiguration,
  ): Promise<ResolvedAttendanceSchedule> {
    const holiday = override.holiday_id
      ? this.versions
        ? await this.versions.findHoliday(
            this.holidayRepository,
            companyId,
            branchId,
            scheduleDate,
            override.holiday_id,
          )
        : await this.holidayRepository.findOne({
            where: { companyId, id: override.holiday_id },
          })
      : await this.resolveHoliday(companyId, branchId, scheduleDate);
    const holidayId = holiday?.id ?? null;
    const resolved =
      !override.is_off_day && override.shift_id
        ? await this.resolveWithShift(
            companyId,
            employeeId,
            scheduleDate,
            override.shift_id,
            timezone,
            override.origin,
            branchId,
            globalConfig,
          )
        : this.buildResolvedWithoutShift({
            employeeId,
            scheduleDate,
            source: override.origin,
            timezone,
            shiftId: null,
            timetableId: override.work_schedule_id,
            branchId,
            isOffDay: override.is_off_day,
            holidayId,
            globalConfig,
          });
    return {
      ...resolved,
      timetableId: override.work_schedule_id,
      holidayId,
      holidayName: holiday?.name,
      isHoliday: holidayId !== null,
      remarks: override.remarks ?? resolved.remarks,
      overrideId: override.id,
    };
  }

  private async resolveFromShiftAssignment(
    companyId: number,
    employeeId: number,
    scheduleDate: string,
    fallbackTimezone: string,
    branchId: number | null,
    globalConfig: GlobalAttendanceConfiguration,
    shiftAssignmentForDate?: (
      scheduleDate: string,
    ) => Pick<
      ShiftAssignment,
      'shiftId' | 'effectiveFrom' | 'effectiveTo' | 'rotationGroupId'
    > | null,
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

    const metadata = {
      effectiveFrom: assignment.effectiveFrom,
      effectiveTo: assignment.effectiveTo,
      holidayName: holiday?.name,
    };
    if (isOffDay || !resolvedShiftId) {
      const resolved = this.buildResolvedWithoutShift({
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
      return { ...resolved, ...metadata };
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
    return { ...base, ...metadata };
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
    companyDefaultOnly = false,
  ): Promise<ResolvedAttendanceSchedule | null> {
    const definition = timetableDefinitionForDate
      ? await timetableDefinitionForDate(scheduleDate)
      : await this.timetableScheduleGenerationService.buildScheduleDefinition(
          companyId,
          employeeId,
          scheduleDate,
          companyDefaultOnly,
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
    const timetable =
      definition.timetableConfiguration ??
      (await this.timetableRepository.findOne({
        where: { id: definition.timetableId, companyId },
      }));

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
    base.workScheduleVersionId = definition.configurationVersionId;
    if (!definition.shiftId)
      base.unpaidBreakMinutes = definition.unpaidBreakMinutes;
    base.isHoliday = !!definition.holidayId;
    base.holidayId = definition.holidayId;
    base.holidayName = definition.holidayName;
    base.effectiveFrom = definition.effectiveFrom;
    base.effectiveTo = definition.effectiveTo;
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
    const version = await this.versions?.find(
      companyId,
      'SHIFT',
      shiftId,
      scheduleDate,
    );
    const shift = this.versions
      ? version?.configuration
        ? this.versions.hydrate(
            this.shiftRepository,
            version.configuration.master,
          )
        : null
      : await this.shiftRepository.findOne({
          where: { id: shiftId, companyId },
        });
    const holiday = await this.resolveHoliday(
      companyId,
      branchId,
      scheduleDate,
    );

    if (
      !shift ||
      (source === 'ADDITIONAL_SHIFT' && shift.status !== ShiftStatusEnum.ACTIVE)
    ) {
      return {
        employeeId,
        scheduleDate,
        source,
        timezone,
        shiftId,
        timetableId: null,
        policyId: globalConfig.policyId,
        policyVersionId: globalConfig.policyVersionId,
        noShowGraceMinutes: globalConfig.noShowGraceMinutes,
        missingCheckoutGraceMinutes: globalConfig.missingCheckoutGraceMinutes,
        autoCalculateAttendance: globalConfig.autoCalculateAttendance,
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

    const workingIntervals = shift.workingIntervals?.length
      ? resolveShiftWorkingIntervals(
          shift.workingIntervals,
          scheduleDate,
          timezone,
        )
      : undefined;
    const scheduleStartAt =
      workingIntervals?.[0].startAt ??
      this.buildDateWithTime(scheduleDate, shift.startTime, timezone);
    const scheduleEndAt =
      workingIntervals?.at(-1)?.endAt ??
      this.buildDateWithTime(
        scheduleDate,
        shift.endTime,
        timezone,
        shift.crossesMidnight || shift.endTime <= shift.startTime,
      );

    const validIntervals =
      workingIntervals?.every(
        (interval, index) =>
          interval.endAt > interval.startAt &&
          (index === 0 ||
            interval.startAt >= workingIntervals[index - 1].endAt),
      ) ?? true;
    const unpaidBreakMinutes = version?.configuration?.breaks
      ? unpaidBreakMinutesForShift(
          version.configuration.breaks,
          shift.workingIntervals,
        )
      : undefined;
    return {
      employeeId,
      scheduleDate,
      source,
      timezone,
      shiftId: shift.id,
      timetableId: null,
      policyId: globalConfig.policyId,
      policyVersionId: globalConfig.policyVersionId,
      noShowGraceMinutes: globalConfig.noShowGraceMinutes,
      missingCheckoutGraceMinutes: globalConfig.missingCheckoutGraceMinutes,
      autoCalculateAttendance: globalConfig.autoCalculateAttendance,
      shiftVersionId: version?.id,
      isNightShift: shift.isNightShift,
      unpaidBreakMinutes,
      halfDayWorkMinutes: shift.halfDayMinutes,
      fullDayWorkMinutes: shift.minimumWorkMinutes,
      expectedWorkMinutes: workingIntervals
        ? Math.max(0, shift.expectedWorkMinutes - (unpaidBreakMinutes ?? 0))
        : shift.expectedWorkMinutes,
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
      scheduleStartAt: validIntervals ? scheduleStartAt : null,
      scheduleEndAt: validIntervals ? scheduleEndAt : null,
      workingIntervals: validIntervals ? workingIntervals : undefined,
      remarks: validIntervals
        ? undefined
        : 'Working intervals overlap or have zero duration after the time-zone transition.',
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
      allowOvertime: shift.allowOvertime ?? globalConfig.allowOvertime,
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
      policyVersionId: input.globalConfig.policyVersionId,
      noShowGraceMinutes: input.globalConfig.noShowGraceMinutes,
      missingCheckoutGraceMinutes:
        input.globalConfig.missingCheckoutGraceMinutes,
      autoCalculateAttendance: input.globalConfig.autoCalculateAttendance,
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
    workDate?: string,
  ): Promise<GlobalAttendanceConfiguration> {
    const revision =
      this.versions && workDate
        ? await this.attendanceCompanyConfigService.resolveForWorkDate(
            companyId,
            employeeId,
            workDate,
            assignedPolicyId,
          )
        : undefined;
    const policy = revision
      ? revision.policy
      : assignedPolicyId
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
      policyVersionId: revision?.versionId,
      absentAfterMinutes: policy?.absent_after_minutes ?? 0,
      noShowGraceMinutes: policy?.no_show_grace_minutes ?? 0,
      missingCheckoutGraceMinutes:
        policy?.missing_checkout_grace_minutes ?? null,
      autoCalculateAttendance: policy?.auto_calculate_attendance ?? true,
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
    if (this.versions)
      return this.versions.findHoliday(
        this.holidayRepository,
        companyId,
        branchId,
        scheduleDate,
      );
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
      .leftJoinAndSelect('employee.company', 'company')
      .where('employee.id = :employeeId', { employeeId })
      .andWhere('employee.company_id = :companyId', { companyId })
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
    return attendanceWallTime(datePart, time, timezone);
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
}
