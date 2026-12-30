import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { EntityManager, Repository } from 'typeorm';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { AttendanceProcessedEvent } from './entities/attendance-processed-event.entity';
import { AttendanceDailySummary } from './entities/attendance-daily-summary.entity';
import { OfficialDutyAssignment } from '../../official-duty/entities/official-duty-assignment.entity';
import { AttendanceDailyStatusEnum } from './enums/attendance-daily-status.enum';
import { AttendanceScheduleResolverService } from './attendance-schedule-resolver.service';
import { AttendanceMobilePunch } from '../mobile-punches/entities/attendance-mobile-punch.entity';
import { LeaveRequest } from '../../leave/entities/leave-request.entity';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { EmployeeDeviceAssignment } from '../../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { ShiftBreak } from '../shift/shift-breaks/entities/shift-break.entity';
import { TimetableDay } from '../timetable/timetable-days/entities/timetable-day.entity';
import { AttendanceDailySummaryAdjustment } from './entities/attendance-daily-summary-adjustment.entity';
import { AttendanceProcessingExceptionsService } from './attendance-processing-exceptions.service';
import { ResolvedAttendanceSchedule } from './entities/resolved-attendance-schedule.type';
import { AttendanceDailyRemarkEnum } from './enums/attendance-daily-remark.enum';
import { AttendanceRoundingModeEnum } from '../policies/enums/attendance-rounding-mode.enum';
import { AttendanceHolidayPolicyModeEnum } from '../policies/enums/attendance-holiday-policy-mode.enum';
import { LeaveBalanceService } from '../../leave/services/leave-balance.service';
import { HrAccessService } from '../../shared/hr-access.service';

type MockRepo<T = unknown> = Record<string, jest.Mock> & { __entity?: T };

const createRepositoryMock = <T>(): MockRepo<T> => ({
  find: jest.fn(),
  findOne: jest.fn(),
  save: jest.fn((value: unknown) => value),
  create: jest.fn((value: unknown) => value),
  remove: jest.fn((value: unknown) => value),
  createQueryBuilder: jest.fn(),
});

const createQueryBuilderMock = () => ({
  innerJoin: jest.fn().mockReturnThis(),
  leftJoinAndSelect: jest.fn().mockReturnThis(),
  select: jest.fn().mockReturnThis(),
  addSelect: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  addOrderBy: jest.fn().mockReturnThis(),
  setParameters: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  getRawOne: jest.fn(),
  getRawMany: jest.fn(),
  getOne: jest.fn(),
  getMany: jest.fn(),
  getManyAndCount: jest.fn(),
});

const buildSchedule = (
  overrides: Partial<ResolvedAttendanceSchedule> = {},
): ResolvedAttendanceSchedule => ({
  employeeId: 1,
  scheduleDate: '2026-06-12',
  source: 'SHIFT_ASSIGNMENT',
  timezone: 'Africa/Dar_es_Salaam',
  shiftId: 10,
  timetableId: null,
  branchId: 2,
  isOffDay: false,
  isHoliday: false,
  holidayId: null,
  scheduleStartAt: new Date('2026-06-12T08:00:00Z'),
  scheduleEndAt: new Date('2026-06-12T17:00:00Z'),
  lateAfterMinutes: 0,
  halfDayAfterMinutes: 0,
  absentAfterMinutes: 0,
  graceInMinutes: 0,
  graceOutMinutes: 0,
  earlyLeaveAfterMinutes: 0,
  allowEarlyCheckin: false,
  allowLateCheckout: false,
  autoAbsentIfNoCheckin: true,
  allowOvertime: false,
  overtimeStartAfterMinutes: 0,
  maxOvertimeMinutes: 0,
  maxOvertimeMinutesPerMonth: 0,
  overtimeRequiresApproval: false,
  requiresCheckout: true,
  ignoreMissingCheckoutIfHoursValid: false,
  roundingMode: AttendanceRoundingModeEnum.NEAREST,
  maxMissingPunchAllowed: 0,
  holidayPolicyMode: AttendanceHolidayPolicyModeEnum.OFF,
  ...overrides,
});

describe('AttendanceDailySummaryService', () => {
  let service: AttendanceDailySummaryService;
  let processedEventRepository: MockRepo<AttendanceProcessedEvent>;
  let dailySummaryRepository: MockRepo<AttendanceDailySummary>;
  let adjustmentRepository: MockRepo<AttendanceDailySummaryAdjustment>;
  let mobilePunchRepository: MockRepo<AttendanceMobilePunch>;
  let leaveRequestRepository: MockRepo<LeaveRequest>;
  let leaveTypeRepository: MockRepo<LeaveType>;
  let businessTripRepository: MockRepo<OfficialDutyAssignment>;
  let employeeRepository: MockRepo<Employee>;
  let employeeDeviceAssignmentRepository: MockRepo<EmployeeDeviceAssignment>;
  let shiftBreakRepository: MockRepo<ShiftBreak>;
  let timetableDayRepository: MockRepo<TimetableDay>;
  let scheduleResolver: { resolveForDate: jest.Mock };
  let exceptionService: { replaceForEmployeeDate: jest.Mock };
  let leaveBalanceService: {
    getFiscalYearFromDate: jest.Mock;
    synchronizeAttendanceImpactForEmployeeYear: jest.Mock;
  };
  let hrAccessService: { getAccessibleEmployeeIds: jest.Mock };
  let timezoneBuilder: ReturnType<typeof createQueryBuilderMock>;
  let processedEventBuilder: ReturnType<typeof createQueryBuilderMock>;
  let mobilePunchBuilder: ReturnType<typeof createQueryBuilderMock>;
  let leaveBuilder: ReturnType<typeof createQueryBuilderMock>;
  let tripBuilder: ReturnType<typeof createQueryBuilderMock>;
  let employeeFilterBuilder: ReturnType<typeof createQueryBuilderMock>;

  beforeEach(() => {
    processedEventRepository = createRepositoryMock();
    dailySummaryRepository = createRepositoryMock();
    dailySummaryRepository.find.mockResolvedValue([]);
    adjustmentRepository = createRepositoryMock();
    mobilePunchRepository = createRepositoryMock();
    leaveRequestRepository = createRepositoryMock();
    leaveTypeRepository = createRepositoryMock();
    businessTripRepository = createRepositoryMock();
    employeeRepository = createRepositoryMock();
    employeeDeviceAssignmentRepository = createRepositoryMock();
    shiftBreakRepository = createRepositoryMock();
    timetableDayRepository = createRepositoryMock();
    scheduleResolver = {
      resolveForDate: jest.fn(),
    };
    exceptionService = {
      replaceForEmployeeDate: jest.fn(() => Promise.resolve([])),
    };
    leaveBalanceService = {
      getFiscalYearFromDate: jest.fn((value: string) => value.slice(0, 4)),
      synchronizeAttendanceImpactForEmployeeYear: jest.fn(() =>
        Promise.resolve([]),
      ),
    };
    hrAccessService = {
      getAccessibleEmployeeIds: jest.fn(),
    };

    timezoneBuilder = createQueryBuilderMock();
    processedEventBuilder = createQueryBuilderMock();
    mobilePunchBuilder = createQueryBuilderMock();
    leaveBuilder = createQueryBuilderMock();
    tripBuilder = createQueryBuilderMock();
    tripBuilder.getMany.mockResolvedValue([]);
    employeeFilterBuilder = createQueryBuilderMock();

    processedEventRepository.createQueryBuilder
      .mockReturnValueOnce(timezoneBuilder)
      .mockReturnValueOnce(processedEventBuilder);
    employeeRepository.createQueryBuilder.mockReturnValue(
      employeeFilterBuilder,
    );
    mobilePunchRepository.createQueryBuilder.mockReturnValue(
      mobilePunchBuilder,
    );
    leaveRequestRepository.createQueryBuilder.mockReturnValue(leaveBuilder);
    businessTripRepository.createQueryBuilder.mockReturnValue(tripBuilder);

    service = new AttendanceDailySummaryService(
      processedEventRepository as unknown as Repository<AttendanceProcessedEvent>,
      dailySummaryRepository as unknown as Repository<AttendanceDailySummary>,
      adjustmentRepository as unknown as Repository<AttendanceDailySummaryAdjustment>,
      mobilePunchRepository as unknown as Repository<AttendanceMobilePunch>,
      leaveRequestRepository as unknown as Repository<LeaveRequest>,
      leaveTypeRepository as unknown as Repository<LeaveType>,
      businessTripRepository as unknown as Repository<OfficialDutyAssignment>,
      employeeRepository as unknown as Repository<Employee>,
      employeeDeviceAssignmentRepository as unknown as Repository<EmployeeDeviceAssignment>,
      shiftBreakRepository as unknown as Repository<ShiftBreak>,
      timetableDayRepository as unknown as Repository<TimetableDay>,
      scheduleResolver as unknown as AttendanceScheduleResolverService,
      exceptionService as unknown as AttendanceProcessingExceptionsService,
      leaveBalanceService as unknown as LeaveBalanceService,
      hrAccessService as unknown as HrAccessService,
    );
  });

  it('cleans up only old unmatched events with retained raw logs for the selected company', async () => {
    const query = {
      delete: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    processedEventRepository.createQueryBuilder
      .mockReset()
      .mockReturnValue(query);
    await expect(service.deletePreviousDayUnmatchedLogs(3)).resolves.toBe(2);
    expect(query.where).toHaveBeenCalledWith('company_id = :companyId', {
      companyId: 3,
    });
    expect(query.andWhere).toHaveBeenCalledWith('employee_id IS NULL');
    expect(query.andWhere).toHaveBeenCalledWith('raw_log_id IS NOT NULL');
    expect(query.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('created_at <'),
      {},
    );
    expect(query.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('attendance_date <'),
    );
  });

  it('refreshes overdue arrivals and closes a no-show even with an older saved cutoff', async () => {
    const query = createQueryBuilderMock();
    dailySummaryRepository.createQueryBuilder.mockReturnValue(query);
    query.getMany.mockResolvedValue([
      {
        companyId: 1,
        employeeId: 1,
        attendanceDate: '2026-06-12',
        scheduleStartAt: new Date('2026-06-12T08:00:00Z'),
        flags: { graceInMinutes: 30 },
      },
      {
        companyId: 1,
        employeeId: 2,
        attendanceDate: '2026-06-12',
        scheduleStartAt: new Date('2026-06-12T08:00:00Z'),
        flags: { graceInMinutes: 90 },
      },
      {
        companyId: 1,
        employeeId: 3,
        attendanceDate: '2026-06-12',
        scheduleStartAt: new Date('2026-06-12T08:00:00Z'),
        flags: {},
      },
      {
        companyId: 1,
        employeeId: 4,
        attendanceDate: '2026-06-12',
        scheduleStartAt: new Date('2026-06-12T06:00:00Z'),
        scheduleEndAt: new Date('2026-06-12T09:00:00Z'),
        arrivalStatus: 'OVERDUE_CHECK_IN',
        calculationVersion: 5,
        flags: {
          attendanceProcessingClosesAt: Date.parse('2026-06-12T21:00:00Z'),
        },
      },
      {
        companyId: 1,
        employeeId: 5,
        attendanceDate: '2026-06-12',
        scheduleStartAt: new Date('2026-06-12T06:00:00Z'),
        scheduleEndAt: new Date('2026-06-12T09:00:00Z'),
        checkInAt: new Date('2026-06-12T06:00:00Z'),
        flags: {
          attendanceProcessingClosesAt: Date.parse('2026-06-12T21:00:00Z'),
        },
      },
      {
        companyId: 1,
        employeeId: 6,
        attendanceDate: '2026-06-12',
        scheduleStartAt: new Date('2026-06-12T08:00:00Z'),
        scheduleEndAt: new Date('2026-06-12T17:00:00Z'),
        arrivalStatus: 'OVERDUE_CHECK_IN',
        calculationVersion: 7,
        flags: {
          attendanceProcessingClosesAt: Date.parse('2026-06-12T09:00:00Z'),
        },
      },
    ]);
    const recompute = jest
      .spyOn(service, 'recomputeForEmployeeDate')
      .mockResolvedValue(true);
    await service.refreshExpiredArrivalGrace(
      [1],
      new Date('2026-06-12T09:00:00Z'),
    );
    expect(recompute.mock.calls).toEqual([
      [1, 1, '2026-06-12', true, true, true],
      [1, 3, '2026-06-12', true, true, true],
      [1, 4, '2026-06-12', true, true, true],
      [1, 6, '2026-06-12', true, true, true],
    ]);
  });

  it('reprocesses later existing attendance dates in order after a correction', async () => {
    dailySummaryRepository.find.mockResolvedValue([
      { attendanceDate: '2026-06-16' },
      { attendanceDate: '2026-06-14' },
      { attendanceDate: '2026-07-01' },
      { attendanceDate: '2026-06-14' },
    ]);
    const recompute = jest
      .spyOn(service, 'recomputeForEmployeeDate')
      .mockResolvedValue(true);
    const cascade = (
      service as unknown as {
        recomputeExistingDatesAfter: (
          companyId: number,
          employeeId: number,
          attendanceDate: string,
        ) => Promise<void>;
      }
    ).recomputeExistingDatesAfter.bind(service);

    await cascade(10, 1, '2026-06-12');

    expect(recompute.mock.calls).toEqual([
      [10, 1, '2026-06-14', false, false],
      [10, 1, '2026-06-16', false, false],
    ]);
  });

  it('uses the configured absence threshold before the checkout window closes', () => {
    const closesAt = (
      service as unknown as {
        attendanceProcessingClosesAt: (
          schedule: ResolvedAttendanceSchedule,
          hasPunch: boolean,
        ) => number | null;
      }
    ).attendanceProcessingClosesAt.bind(service);
    const schedule = buildSchedule({
      scheduleEndAt: new Date('2026-06-12T17:00:00.000Z'),
      absentAfterMinutes: 240,
      graceInMinutes: 15,
      noShowGraceMinutes: 10,
      missingCheckoutGraceMinutes: 30,
    });

    expect(closesAt(schedule, false)).toBe(
      new Date('2026-06-12T12:15:00.000Z').getTime(),
    );
    expect(closesAt({ ...schedule, absentAfterMinutes: 0 }, false)).toBe(
      new Date('2026-06-12T17:10:00.000Z').getTime(),
    );
    expect(closesAt(schedule, true)).toBe(
      new Date('2026-06-12T17:30:00.000Z').getTime(),
    );
    expect(
      closesAt(
        { ...schedule, flexibleStartTo: new Date('2026-06-12T09:00:00Z') },
        false,
      ),
    ).toBe(new Date('2026-06-12T13:15:00Z').getTime());
    expect(closesAt(buildSchedule({ scheduleEndAt: null }), false)).toBeNull();
  });

  it('keeps attendance adjustments and leave refresh inside the approval transaction', async () => {
    const query = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn(),
    };
    const scopedRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 501 }),
      createQueryBuilder: () => query,
      create: jest.fn((value: unknown) => value),
      save: jest.fn(),
    };
    const manager = {
      getRepository: () => scopedRepository,
    } as unknown as EntityManager;
    const recompute = jest
      .spyOn(
        AttendanceDailySummaryService.prototype,
        'recomputeForEmployeeDate',
      )
      .mockResolvedValue(true);
    try {
      await service.upsertAdjustment(
        10,
        501,
        '2026-10-17',
        {},
        90,
        {},
        manager,
      );
      expect(scopedRepository.save).toHaveBeenCalled();
      expect(adjustmentRepository.save).not.toHaveBeenCalled();
      expect(scopedRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
      await service['inTransaction'](manager)[
        'refreshAttendanceAffectedLeaveBalances'
      ](10, 501, '2026', 'Test');
      expect(
        leaveBalanceService.synchronizeAttendanceImpactForEmployeeYear,
      ).toHaveBeenCalledWith(
        10,
        expect.objectContaining({ id: 501 }),
        '2026',
        manager,
        'Test',
      );
    } finally {
      recompute.mockRestore();
    }
  });

  it('loads the employee fields leave accrual needs before refreshing balances', async () => {
    const employee = {
      id: 501,
      primary_branch_id: 1,
      primary_department_id: 2,
      primary_position_id: 3,
      hire_date: '2026-11-01',
      exit_date: null,
    };
    employeeRepository.findOne.mockResolvedValue(employee);

    await service['refreshAttendanceAffectedLeaveBalances'](
      10,
      501,
      '2026',
      'Test',
    );

    // Without hire_date the leave engine accrues from the leave-year start,
    // so a mid-year hire would be credited a full year of annual leave.
    expect(employeeRepository.findOne).toHaveBeenCalledWith({
      where: { id: 501 },
      select: expect.objectContaining({
        hire_date: true,
        exit_date: true,
        grade_id: true,
        employment_type: true,
        confirmation_status: true,
        probation_start_date: true,
        probation_end_date: true,
        confirmation_due_date: true,
        confirmation_date: true,
        gender: true,
      }) as Record<string, boolean>,
    });
    expect(
      leaveBalanceService.synchronizeAttendanceImpactForEmployeeYear,
    ).toHaveBeenCalledWith(10, employee, '2026', undefined, 'Test');
  });

  it('persists absences for scheduled no-show days', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(buildSchedule());
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    const result = await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(result).toBe(true);
    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.ABSENT,
        attendanceDate: '2026-06-12',
        remarks: expect.arrayContaining([
          AttendanceDailyRemarkEnum.MISSING_BOTH_CHECK_IN_AND_CHECK_OUT,
        ]) as AttendanceDailyRemarkEnum[],
      }),
    );
    expect(exceptionService.replaceForEmployeeDate).toHaveBeenCalled();
    expect(
      leaveBalanceService.synchronizeAttendanceImpactForEmployeeYear,
    ).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ id: 1 }),
      '2026',
      undefined,
      'Attendance summary recalculated',
    );
  });

  it('persists a missing schedule for an eligible employee who has no account or punches', async () => {
    employeeRepository.findOne.mockResolvedValue({
      id: 1,
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    employeeFilterBuilder.getRawMany.mockResolvedValue([{ employeeId: 1 }]);
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        source: 'NONE',
        shiftId: null,
        scheduleStartAt: null,
        scheduleEndAt: null,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);

    await expect(
      service.rebuildSummariesForRange({
        companyId: 10,
        startDate: '2026-06-12',
        endDate: '2026-06-12',
      }),
    ).resolves.toEqual({
      employeeCount: 1,
      daysComputed: 1,
      summariesUpserted: 1,
    });
    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.NO_SHIFT_SCHEDULE,
        scheduleSnapshot: expect.objectContaining({
          classification: 'NO_SCHEDULE',
        }) as unknown,
      }),
    );
    expect(exceptionService.replaceForEmployeeDate).toHaveBeenCalledWith(
      10,
      1,
      '2026-06-12',
      [
        expect.objectContaining({
          exceptionType: 'NO_SCHEDULE_FOUND',
        }),
      ],
    );
  });

  it.each([
    [{}, AttendanceDailyStatusEnum.BUSINESS_TRIP],
    [{ isOffDay: true }, AttendanceDailyStatusEnum.OFF_DAY],
    [{ isHoliday: true }, AttendanceDailyStatusEnum.HOLIDAY],
  ] as const)(
    'applies approved trip coverage to the work calendar (%#)',
    async (day, status) => {
      employeeRepository.findOne.mockResolvedValue({
        employment_status: EmploymentStatusEnum.ACTIVE,
        id: 1,
        exit_date: null,
      });
      dailySummaryRepository.findOne.mockResolvedValue(null);
      timezoneBuilder.getRawOne.mockResolvedValue(null);
      scheduleResolver.resolveForDate.mockResolvedValue(buildSchedule(day));
      processedEventBuilder.getMany.mockResolvedValue([]);
      mobilePunchBuilder.getMany.mockResolvedValue([]);
      leaveBuilder.getOne.mockResolvedValue(null);
      tripBuilder.getOne.mockResolvedValue({
        id: 18,
        activityType: 'BUSINESS_TRIP',
      });
      adjustmentRepository.findOne.mockResolvedValue(null);
      shiftBreakRepository.find.mockResolvedValue([]);

      await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

      expect(dailySummaryRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          attendanceStatus: status,
          lateMinutes: 0,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          flags: expect.objectContaining({ officialDutyAssignmentId: 18 }),
        }),
      );
      expect(exceptionService.replaceForEmployeeDate).toHaveBeenCalledWith(
        10,
        1,
        '2026-06-12',
        [],
      );
    },
  );

  it('records exempt no-show days as not tracked without exceptions', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
      attendance_exempt_from: '2026-06-01',
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(buildSchedule());
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.NOT_TRACKED,
        remarks: [],
      }),
    );
    expect(exceptionService.replaceForEmployeeDate).toHaveBeenCalledWith(
      10,
      1,
      '2026-06-12',
      [],
    );
  });

  it('keeps tracking days before the exemption date', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
      attendance_exempt_from: '2026-06-13',
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(buildSchedule());
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.ABSENT,
      }),
    );
  });

  it('marks exempt employees present, not late, when they punch', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
      attendance_exempt_from: '2026-06-01',
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({ lateAfterMinutes: 10 }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 21,
        rawLogId: 201,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T09:30:00Z'),
      },
      {
        id: 22,
        rawLogId: 202,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T17:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.PRESENT,
        lateMinutes: 0,
      }),
    );
  });

  it('treats approved mobile punches as attendance events', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({ requiresCheckout: false, maxMissingPunchAllowed: 1 }),
    );
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([
      {
        id: 44,
        punchTime: new Date('2026-06-12T08:05:00Z'),
      },
    ]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    const result = await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(result).toBe(true);
    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.PRESENT,
        checkInAt: new Date('2026-06-12T08:05:00Z'),
        remarks: [],
      }),
    );
  });

  it('deducts unpaid shift breaks from worked minutes', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(buildSchedule());
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 11,
        rawLogId: 101,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:00:00Z'),
      },
      {
        id: 12,
        rawLogId: 102,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T17:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([
      { durationMinutes: 60, isPaid: false },
    ]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        workMinutes: 480,
        breakMinutes: 60,
      }),
    );
  });

  it.each([
    ['an even number of door scans', ['07:19', '08:23', '16:38', '17:16'], []],
    ['an odd number of door scans', ['07:19', '08:23', '17:16'], []],
    [
      'explicit break punches',
      ['07:19', '12:00', '13:30', '17:16'],
      ['UNKNOWN', 'BREAK_OUT', 'BREAK_IN', 'UNKNOWN'],
    ],
  ])(
    'counts worked time correctly with %s',
    async (_label, times, directions) => {
      employeeRepository.findOne.mockResolvedValue({
        id: 1,
        employment_status: EmploymentStatusEnum.ACTIVE,
        exit_date: null,
      });
      dailySummaryRepository.findOne.mockResolvedValue(null);
      timezoneBuilder.getRawOne.mockResolvedValue(null);
      scheduleResolver.resolveForDate.mockResolvedValue(
        buildSchedule({ halfDayWorkMinutes: 240, fullDayWorkMinutes: 300 }),
      );
      processedEventBuilder.getMany.mockResolvedValue(
        times.map((time, index) => ({
          id: index + 1,
          rawLogId: index + 100,
          deviceId: 5,
          employeeNo: 'EMP-001',
          direction: directions[index] ?? 'UNKNOWN',
          eventTime: new Date(`2026-06-12T${time}:00Z`),
        })),
      );
      mobilePunchBuilder.getMany.mockResolvedValue([]);
      leaveBuilder.getOne.mockResolvedValue(null);
      tripBuilder.getOne.mockResolvedValue(null);
      adjustmentRepository.findOne.mockResolvedValue(null);
      shiftBreakRepository.find.mockResolvedValue([
        { durationMinutes: 60, isPaid: false },
      ]);

      await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

      const breakMinutes = directions.length ? 90 : 60;
      expect(dailySummaryRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          attendanceStatus: AttendanceDailyStatusEnum.PRESENT,
          punchStatus: 'COMPLETE',
          breakMinutes,
          // 07:19 to 17:16 less the break, rounded to 5 minutes.
          workMinutes: 595 - breakMinutes,
        }),
      );
    },
  );

  it('deducts a split-shift gap exactly once and records both working sessions', async () => {
    employeeRepository.findOne.mockResolvedValue({
      id: 1,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
    });
    const hours = (time: string) => new Date(`2026-06-12T${time}:00Z`);
    const intervals = [
      { startAt: hours('08:00'), endAt: hours('11:00') },
      { startAt: hours('14:00'), endAt: hours('17:00') },
    ];
    scheduleResolver.resolveForDate.mockResolvedValue({
      ...buildSchedule(),
      expectedWorkMinutes: 360,
      unpaidBreakMinutes: 0,
      workingIntervals: intervals,
    });
    processedEventBuilder.getMany.mockResolvedValue(
      ['08:00', '11:00', '14:00', '17:00'].map((time, index) => ({
        id: index + 20,
        rawLogId: index + 100,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: hours(time),
      })),
    );
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        workMinutes: 360,
        breakMinutes: 180,
        scheduleSnapshot: expect.objectContaining({
          scheduled: expect.objectContaining({
            workingMinutes: 360,
            intervals: intervals.map(({ startAt, endAt }) => ({
              startsAt: startAt.toISOString(),
              endsAt: endAt.toISOString(),
            })),
          }),
        }),
      }),
    );
  });

  it('requires separate punch pairs for independently assigned shifts', async () => {
    employeeRepository.findOne.mockResolvedValue({
      id: 1,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
    });
    const hours = (time: string) => new Date(`2026-06-12T${time}:00Z`);
    const intervals = [
      { startAt: hours('08:00'), endAt: hours('11:00') },
      { startAt: hours('14:00'), endAt: hours('17:00') },
    ];
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        source: 'MULTIPLE_SHIFTS',
        expectedWorkMinutes: 360,
        unpaidBreakMinutes: 0,
        scheduleStartAt: intervals[0].startAt,
        scheduleEndAt: intervals[1].endAt,
        workingIntervals: intervals,
        shiftSessions: intervals.map((interval, index) => ({
          ...interval,
          shiftId: index + 1,
          expectedMinutes: 180,
          workingIntervals: [interval],
          night: false,
        })),
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue(
      ['08:00', '17:00'].map((time, index) => ({
        id: index + 1,
        rawLogId: index + 10,
        employeeNo: 'EMP-001',
        eventTime: hours(time),
        direction: index ? 'OUT' : 'IN',
      })),
    );
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ workMinutes: 0, punchStatus: 'INVALID' }),
    );
  });

  it('keeps an overnight shift on its start date and accepts exact schedule boundaries', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        scheduleDate: '2026-06-12',
        timezone: 'Africa/Dar_es_Salaam',
        scheduleStartAt: new Date('2026-06-12T20:00:00Z'),
        scheduleEndAt: new Date('2026-06-13T05:00:00Z'),
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 61,
        rawLogId: 601,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T20:00:00Z'),
      },
      {
        id: 62,
        rawLogId: 602,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-13T05:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(processedEventBuilder.andWhere).toHaveBeenCalledWith(
      'event.event_time >= :windowStart',
      { windowStart: new Date('2026-06-12T08:00:00.000Z') },
    );
    expect(processedEventBuilder.andWhere).toHaveBeenCalledWith(
      'event.event_time <= :windowEnd',
      { windowEnd: new Date('2026-06-13T17:00:00.000Z') },
    );
    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceDate: '2026-06-12',
        checkInAt: new Date('2026-06-12T20:00:00Z'),
        checkOutAt: new Date('2026-06-13T05:00:00Z'),
        lateMinutes: 0,
        earlyDepartureMinutes: 0,
        workMinutes: 540,
      }),
    );
  });

  it('removes summaries after an employee exit date', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: '2026-06-10',
    });
    dailySummaryRepository.findOne.mockResolvedValue({
      id: 99,
      companyId: 10,
      employeeId: 1,
      attendanceDate: '2026-06-12',
    });

    const result = await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(result).toBe(false);
    expect(dailySummaryRepository.remove).toHaveBeenCalledWith(
      expect.objectContaining({ id: 99 }),
    );
    expect(scheduleResolver.resolveForDate).not.toHaveBeenCalled();
  });

  it('skips recomputation when the employee record is missing', async () => {
    employeeRepository.findOne.mockResolvedValue(null);

    const result = await service.recomputeForEmployeeDate(
      10,
      999,
      '2026-06-12',
    );

    expect(result).toBe(false);
    expect(dailySummaryRepository.save).not.toHaveBeenCalled();
    expect(scheduleResolver.resolveForDate).not.toHaveBeenCalled();
  });

  it('filters missing employees out of explicit rebuild requests', async () => {
    employeeFilterBuilder.getRawMany.mockResolvedValue([]);

    const result = await service.rebuildSummariesForRange({
      companyId: 10,
      startDate: '2026-06-12',
      endDate: '2026-06-12',
      employeeId: 999,
    });

    expect(result).toEqual({
      employeeCount: 0,
      daysComputed: 0,
      summariesUpserted: 0,
    });
    expect(employeeFilterBuilder.where).toHaveBeenCalledWith(
      'employee.id IN (:...employeeIds)',
      { employeeIds: [999] },
    );
  });

  it('marks a day as late when check-in crosses only the late threshold', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        graceInMinutes: 30,
        lateAfterMinutes: 30,
        halfDayAfterMinutes: 240,
        absentAfterMinutes: 480,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 21,
        rawLogId: 201,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:45:00Z'),
      },
      {
        id: 22,
        rawLogId: 202,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T17:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.LATE,
        lateMinutes: 45,
      }),
    );
  });

  it('reduces the work requirement for approved first-half leave', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        expectedWorkMinutes: 480,
        fullDayWorkMinutes: 480,
        halfDayWorkMinutes: 240,
        lateAfterMinutes: 10,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      { id: 21, eventTime: new Date('2026-06-12T12:30:00Z'), direction: 'IN' },
      { id: 22, eventTime: new Date('2026-06-12T17:00:00Z'), direction: 'OUT' },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue({
      duration_type: 'HALF_DAY',
      half_day_session: 'FIRST_HALF',
      leave_type: { code: 'ANNUAL', name: 'Annual leave', is_paid: true },
    });
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([
      { isPaid: false, durationMinutes: 60 },
    ]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.PRESENT,
        lateMinutes: 0,
        workMinutes: 240,
        flags: expect.objectContaining({
          expectedWorkMinutes: 240,
          approvedTimeOffMinutes: 240,
          approvedTimeOffType: 'Annual leave',
        }),
      }),
    );
  });

  it('caps overtime minutes using the resolved schedule limits', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        allowOvertime: true,
        overtimeStartAfterMinutes: 15,
        maxOvertimeMinutes: 30,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 31,
        rawLogId: 301,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:00:00Z'),
      },
      {
        id: 32,
        rawLogId: 302,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T18:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.OVERTIME,
        overtimeMinutes: 30,
      }),
    );
  });

  it('applies the remaining monthly overtime allowance after earlier summaries', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    dailySummaryRepository.find.mockResolvedValue([
      { attendanceDate: '2026-06-11', overtimeMinutes: 45 },
    ]);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        allowOvertime: true,
        maxOvertimeMinutesPerMonth: 90,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 33,
        rawLogId: 303,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:00:00Z'),
      },
      {
        id: 34,
        rawLogId: 304,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T19:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 10,
          employeeId: 1,
        }),
      }),
    );
    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        overtimeMinutes: 45,
        flags: expect.objectContaining({
          monthlyOvertimeLimitMinutes: 90,
          monthlyOvertimeUsedBeforeDateMinutes: 45,
          monthlyOvertimeCappedMinutes: 75,
        }),
      }),
    );
  });

  it('marks worked off days distinctly while counting worked minutes as overtime', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        isOffDay: true,
        allowOvertime: true,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 41,
        rawLogId: 401,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:00:00Z'),
      },
      {
        id: 42,
        rawLogId: 402,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T12:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.OFF_DAY_PRESENT,
        overtimeMinutes: 240,
      }),
    );
  });

  it.each([{ isOffDay: true }, { isHoliday: true }])(
    'does not count special-day work as overtime when the shift disables overtime (%#)',
    async (specialDay) => {
      employeeRepository.findOne.mockResolvedValue({
        employment_status: EmploymentStatusEnum.ACTIVE,
        id: 1,
        exit_date: null,
      });
      dailySummaryRepository.findOne.mockResolvedValue(null);
      timezoneBuilder.getRawOne.mockResolvedValue(null);
      scheduleResolver.resolveForDate.mockResolvedValue(
        buildSchedule(specialDay),
      );
      processedEventBuilder.getMany.mockResolvedValue([
        {
          id: 61,
          rawLogId: 601,
          deviceId: 5,
          employeeNo: 'EMP-001',
          eventTime: new Date('2026-06-12T08:00:00Z'),
        },
        {
          id: 62,
          rawLogId: 602,
          deviceId: 5,
          employeeNo: 'EMP-001',
          eventTime: new Date('2026-06-12T12:00:00Z'),
        },
      ]);
      mobilePunchBuilder.getMany.mockResolvedValue([]);
      leaveBuilder.getOne.mockResolvedValue(null);
      tripBuilder.getOne.mockResolvedValue(null);
      adjustmentRepository.findOne.mockResolvedValue(null);
      shiftBreakRepository.find.mockResolvedValue([]);

      await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

      expect(dailySummaryRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ overtimeMinutes: 0 }),
      );
    },
  );

  it('keeps off days without punches as off days', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        isOffDay: true,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.OFF_DAY,
        overtimeMinutes: 0,
      }),
    );
  });

  it('treats optional holidays with attendance events as worked days', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        isHoliday: true,
        holidayId: 91,
        holidayPolicyMode: AttendanceHolidayPolicyModeEnum.OPTIONAL,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 51,
        rawLogId: 501,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:00:00Z'),
      },
      {
        id: 52,
        rawLogId: 502,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T12:00:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    const saveCalls = (dailySummaryRepository.save as jest.Mock).mock
      .calls as Partial<AttendanceDailySummary>[][];
    const savedSummary = saveCalls[0][0];

    expect(savedSummary.attendanceStatus).not.toBe(
      AttendanceDailyStatusEnum.HOLIDAY,
    );
    expect(savedSummary.flags).toEqual(
      expect.objectContaining({
        holidayPolicyMode: AttendanceHolidayPolicyModeEnum.OPTIONAL,
      }),
    );
  });

  it('rounds work and overtime minutes and marks overtime for manual review when approval is required', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        allowOvertime: true,
        overtimeStartAfterMinutes: 0,
        overtimeRequiresApproval: true,
        roundingMode: AttendanceRoundingModeEnum.UP,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([
      {
        id: 61,
        rawLogId: 601,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T08:00:00Z'),
      },
      {
        id: 62,
        rawLogId: 602,
        deviceId: 5,
        employeeNo: 'EMP-001',
        eventTime: new Date('2026-06-12T17:07:00Z'),
      },
    ]);
    mobilePunchBuilder.getMany.mockResolvedValue([]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.OVERTIME,
        workMinutes: 550,
        overtimeMinutes: 10,
        remarks: expect.arrayContaining([
          AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED,
        ]) as AttendanceDailyRemarkEnum[],
        flags: expect.objectContaining({
          roundingMode: AttendanceRoundingModeEnum.UP,
          overtimeRequiresApproval: true,
        }) as Record<string, unknown>,
      }),
    );
  });

  it('marks single-punch days for manual review when they exceed the allowed missing punch count', async () => {
    employeeRepository.findOne.mockResolvedValue({
      employment_status: EmploymentStatusEnum.ACTIVE,
      id: 1,
      exit_date: null,
    });
    dailySummaryRepository.findOne.mockResolvedValue(null);
    timezoneBuilder.getRawOne.mockResolvedValue(null);
    scheduleResolver.resolveForDate.mockResolvedValue(
      buildSchedule({
        requiresCheckout: false,
        maxMissingPunchAllowed: 0,
      }),
    );
    processedEventBuilder.getMany.mockResolvedValue([]);
    mobilePunchBuilder.getMany.mockResolvedValue([
      {
        id: 71,
        punchTime: new Date('2026-06-12T08:05:00Z'),
      },
    ]);
    leaveBuilder.getOne.mockResolvedValue(null);
    tripBuilder.getOne.mockResolvedValue(null);
    adjustmentRepository.findOne.mockResolvedValue(null);
    shiftBreakRepository.find.mockResolvedValue([]);

    await service.recomputeForEmployeeDate(10, 1, '2026-06-12');

    expect(dailySummaryRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendanceStatus: AttendanceDailyStatusEnum.PRESENT,
        remarks: expect.arrayContaining([
          AttendanceDailyRemarkEnum.MANUAL_REVIEW_REQUIRED,
        ]) as AttendanceDailyRemarkEnum[],
        flags: expect.objectContaining({
          maxMissingPunchAllowed: 0,
        }) as Record<string, unknown>,
      }),
    );
  });
});
