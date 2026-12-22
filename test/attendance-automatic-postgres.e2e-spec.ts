import { randomUUID } from 'node:crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import { PostgresAdvisoryLockService } from '../src/common/database/postgres-advisory-lock.service';
import { AttendanceDevice } from '../src/modules/access-control/attendance-devices/entities/attendance-device.entity';
import { EmployeeDeviceAssignment } from '../src/modules/access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { HikvisionAttendanceLog } from '../src/modules/hikvision/entities/hikvision-attendance-log.entity';
import { AttendanceCheckpoint } from '../src/modules/hr/attendance/checkpoints/entities/attendance-checkpoint.entity';
import { AttendanceMobilePunch } from '../src/modules/hr/attendance/mobile-punches/entities/attendance-mobile-punch.entity';
import { AttendancePolicy } from '../src/modules/hr/attendance/policies/entities/attendance-policy.entity';
import { AttendanceHolidayPolicyModeEnum } from '../src/modules/hr/attendance/policies/enums/attendance-holiday-policy-mode.enum';
import { AttendanceRoundingModeEnum } from '../src/modules/hr/attendance/policies/enums/attendance-rounding-mode.enum';
import { AttendanceDailySummaryService } from '../src/modules/hr/attendance/processing/attendance-daily-summary.service';
import { AttendanceEventDirectionResolverService } from '../src/modules/hr/attendance/processing/attendance-event-direction-resolver.service';
import { AttendanceEventIngestionService } from '../src/modules/hr/attendance/processing/attendance-event-ingestion.service';
import { AttendanceProcessingCronService } from '../src/modules/hr/attendance/processing/attendance-processing-cron.service';
import { AttendanceProcessingExceptionsService } from '../src/modules/hr/attendance/processing/attendance-processing-exceptions.service';
import { AttendanceProcessingService } from '../src/modules/hr/attendance/processing/attendance-processing.service';
import { AttendanceRecalculationService } from '../src/modules/hr/attendance/processing/attendance-recalculation.service';
import { AttendanceDailySummaryAdjustment } from '../src/modules/hr/attendance/processing/entities/attendance-daily-summary-adjustment.entity';
import { AttendanceDailySummary } from '../src/modules/hr/attendance/processing/entities/attendance-daily-summary.entity';
import { AttendanceProcessedEvent } from '../src/modules/hr/attendance/processing/entities/attendance-processed-event.entity';
import { AttendanceProcessingException } from '../src/modules/hr/attendance/processing/entities/attendance-processing-exception.entity';
import { AttendanceRecalculationJob } from '../src/modules/hr/attendance/processing/entities/attendance-recalculation-job.entity';
import { ResolvedAttendanceSchedule } from '../src/modules/hr/attendance/processing/entities/resolved-attendance-schedule.type';
import { ShiftBreak } from '../src/modules/hr/attendance/shift/shift-breaks/entities/shift-break.entity';
import { TimetableDay } from '../src/modules/hr/attendance/timetable/timetable-days/entities/timetable-day.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { LeaveRequest } from '../src/modules/hr/leave/entities/leave-request.entity';
import { LeaveType } from '../src/modules/hr/leave/entities/leave-type.entity';
import { OfficialDutyAssignment } from '../src/modules/hr/official-duty/entities/official-duty-assignment.entity';
import {
  addDaysToDateOnly,
  formatDateInTimeZone,
} from '../src/modules/hr/shared/hr.utils';

jest.setTimeout(180_000);

describe('Automatic attendance pipeline against PostgreSQL', () => {
  const timezone = 'Africa/Dar_es_Salaam';
  let runner: QueryRunner;
  let summaries: AttendanceDailySummaryService;
  let cron: AttendanceProcessingCronService;
  let companyId: number;
  let employeeId: number;
  let policyId: number;
  let today: string;
  let previousDay: string;
  const at = (date: string, time: string) =>
    new Date(`${date}T${time}:00+03:00`);

  beforeAll(async () => {
    await AppDataSource.initialize();
  });

  beforeEach(async () => {
    today = formatDateInTimeZone(new Date(), timezone);
    previousDay = addDaysToDateOnly(today, -1);
    runner = AppDataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    const manager = runner.manager;
    const repo = manager.getRepository.bind(manager);
    const dataSource = {
      transaction: manager.transaction.bind(manager),
      getRepository: repo,
    } as unknown as DataSource;
    const lock = {
      runWithLock: async (_key: string, run: () => Promise<unknown>) => ({
        acquired: true,
        result: await run(),
      }),
    } as PostgresAdvisoryLockService;
    const [company] = await runner.query<{ id: number }[]>(
      `INSERT INTO companies (name, slug, metadata) VALUES ('Clock test', 'attendance-clock-test', $1) RETURNING id`,
      [{ timezone }],
    );
    companyId = company.id;
    const [employee] = await runner.query<{ id: number }[]>(
      `INSERT INTO employees (company_id, employee_no, first_name, last_name, gender, version, employment_status, hire_date)
       VALUES ($1, 'E-100', 'Clock', 'Employee', 'male', 1, 'active', $2) RETURNING id`,
      [companyId, previousDay],
    );
    employeeId = employee.id;
    const policy = await repo(AttendancePolicy).save(
      repo(AttendancePolicy).create({
        company_id: companyId,
        name: 'Attendance clock',
        is_active: true,
        half_day_after_minutes: 180,
        absent_after_minutes: 240,
        no_show_grace_minutes: 15,
        missing_checkout_grace_minutes: 20,
      }),
    );
    policyId = policy.id;
    const scheduleResolver = {
      resolveForDate: (
        _tenant: number,
        person: number,
        date: string,
      ): Promise<ResolvedAttendanceSchedule> =>
        Promise.resolve({
          employeeId: person,
          scheduleDate: date,
          source: 'EMPLOYEE_TIMETABLE',
          timezone,
          shiftId: null,
          timetableId: null,
          branchId: null,
          holidayId: null,
          isOffDay: false,
          isHoliday: false,
          allowRemoteAttendance: false,
          requireGeofence: false,
          scheduleStartAt: at(date, '08:00'),
          scheduleEndAt: at(date, '17:00'),
          policyId,
          autoCalculateAttendance: policy.auto_calculate_attendance,
          noShowGraceMinutes: policy.no_show_grace_minutes,
          missingCheckoutGraceMinutes: policy.missing_checkout_grace_minutes,
          lateAfterMinutes: 10,
          halfDayAfterMinutes: policy.half_day_after_minutes,
          absentAfterMinutes: policy.absent_after_minutes,
          halfDayWorkMinutes: 240,
          graceInMinutes: 10,
          graceOutMinutes: 0,
          earlyLeaveAfterMinutes: 0,
          allowEarlyCheckin: true,
          allowLateCheckout: true,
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
        }),
    };
    const exceptions = new AttendanceProcessingExceptionsService(
      repo(AttendanceProcessingException),
      repo(EmployeeDeviceAssignment),
    );
    summaries = new AttendanceDailySummaryService(
      repo(AttendanceProcessedEvent),
      repo(AttendanceDailySummary),
      repo(AttendanceDailySummaryAdjustment),
      repo(AttendanceMobilePunch),
      repo(LeaveRequest),
      repo(LeaveType),
      repo(OfficialDutyAssignment),
      repo(Employee),
      repo(EmployeeDeviceAssignment),
      repo(ShiftBreak),
      repo(TimetableDay),
      scheduleResolver as never,
      exceptions,
      {
        getFiscalYearFromDate: (day: string) => day.slice(0, 4),
        synchronizeAttendanceImpactForEmployeeYear: jest.fn(),
      } as never,
      { getAccessibleEmployeeIds: jest.fn().mockResolvedValue(null) } as never,
    );
    const processing = new AttendanceProcessingService(
      repo(HikvisionAttendanceLog),
      repo(AttendanceProcessedEvent),
      {
        resolveEmployeeId: jest
          .fn()
          .mockResolvedValue({ employeeId, reason: 'ASSIGNMENT_MAP' }),
      } as never,
      exceptions,
      summaries,
      new AttendanceEventDirectionResolverService(),
      repo(AttendancePolicy),
      repo(AttendanceCheckpoint),
    );
    const jobs = new AttendanceRecalculationService(
      repo(AttendanceRecalculationJob),
      repo(AttendanceDevice),
      repo(EmployeeDeviceAssignment),
      {} as never,
      processing,
      summaries,
      lock,
    );
    const ingestion = new AttendanceEventIngestionService(
      dataSource,
      repo(AttendanceMobilePunch),
      repo(AttendanceProcessedEvent),
      summaries,
    );
    cron = new AttendanceProcessingCronService(
      repo(HikvisionAttendanceLog),
      summaries,
      ingestion,
      jobs,
      lock,
      {} as never,
      {} as never,
      {} as never,
      { applyDueEdits: jest.fn() } as never,
      { syncAttendance: jest.fn() } as never,
    );
    jest.useFakeTimers({
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'queueMicrotask',
        'performance',
      ],
    });
  });

  afterEach(async () => {
    jest.useRealTimers();
    if (!runner || runner.isReleased) return;
    await runner.rollbackTransaction();
    await runner.release();
  });

  afterAll(async () => {
    if (AppDataSource.isInitialized) await AppDataSource.destroy();
  });

  const rowFor = (date: string) =>
    runner.manager.getRepository(AttendanceDailySummary).findOneByOrFail({
      companyId,
      employeeId,
      attendanceDate: date,
    });
  const addMobile = (time: string, type: string, status: string) =>
    runner.query<{ id: number }[]>(
      `INSERT INTO attendance_mobile_punches (company_id,employee_id,policy_set_id,punch_type,punch_time,attendance_date,client_request_id,validation_status,payload_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7::uuid,$8,($7::uuid)::text) RETURNING id`,
      [
        companyId,
        employeeId,
        policyId,
        type,
        at(today, time),
        today,
        randomUUID(),
        status,
      ],
    );

  it('runs daily summary recalculation queries sequentially on one connection', async () => {
    jest.setSystemTime(at(today, '08:00'));
    await addMobile('07:58', 'CHECK_IN', 'APPROVED');
    const query = runner.query.bind(runner);
    let inFlight = 0;
    let maxInFlight = 0;
    const querySpy = jest
      .spyOn(runner, 'query')
      .mockImplementation(async (...args: Parameters<QueryRunner['query']>) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          return await query(...args);
        } finally {
          inFlight -= 1;
        }
      });

    try {
      await expect(
        summaries.rebuildSummariesForEmployeeDates({
          companyId,
          employeeDates: [{ employeeId, attendanceDate: today }],
        }),
      ).resolves.toMatchObject({ summariesUpserted: 1 });
      expect(maxInFlight).toBe(1);
    } finally {
      querySpy.mockRestore();
    }
  });

  it('keeps an early arrival with an early checkout present through recalculation', async () => {
    jest.setSystemTime(at(today, '08:00'));
    await addMobile('07:58', 'CHECK_IN', 'APPROVED');
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'PRESENT',
      arrivalStatus: 'EARLY_ARRIVAL',
      departureStatus: 'NOT_YET_CHECKED_OUT',
    });

    jest.setSystemTime(at(today, '10:02'));
    await addMobile('10:01', 'CHECK_OUT', 'APPROVED');
    await cron.runIncrementalProcessing();
    const expected = {
      primaryStatus: 'PRESENT',
      punchStatus: 'COMPLETE',
      arrivalStatus: 'EARLY_ARRIVAL',
      departureStatus: 'EARLY_DEPARTURE',
    };
    expect(await rowFor(today)).toMatchObject(expected);

    await runner.query(
      `UPDATE attendance_daily_summaries SET primary_status='ABSENT', calculation_version=6
       WHERE company_id=$1 AND employee_id=$2 AND attendance_date=$3`,
      [companyId, employeeId, today],
    );
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject(expected);

    jest.setSystemTime(at(today, '17:20'));
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      ...expected,
      attendanceStatus: 'ABSENT',
    });
  });

  it('creates daily records, recovers a previous-day device punch, honors review, and converges after late punches', async () => {
    jest.setSystemTime(at(today, '08:00'));
    await runner.query(
      `INSERT INTO hikvision_attendance_logs (company_id,employee_no,event_time,major,minor,event_key,raw_payload,source_timezone)
       VALUES ($1,'E-100',$2,5,1,'clock-test-previous-in','{}',$3)`,
      [companyId, at(previousDay, '08:00'), timezone],
    );
    await cron.runIncrementalProcessing();
    expect(await rowFor(previousDay)).toMatchObject({
      primaryStatus: 'PRESENT',
      punchStatus: 'MISSING_CHECK_OUT',
    });
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'NOT_YET_CHECKED_IN',
      punchStatus: 'NOT_YET_CHECKED_IN',
    });

    jest.setSystemTime(at(today, '12:09'));
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'NOT_YET_CHECKED_IN',
      arrivalStatus: 'OVERDUE_CHECK_IN',
    });

    jest.setSystemTime(at(today, '12:10'));
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'ABSENT',
      punchStatus: 'MISSING_BOTH',
    });

    const [review] = await addMobile('08:20', 'CHECK_IN', 'PENDING_OVERRIDE');
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'PENDING',
      punchStatus: 'PENDING_REVIEW',
    });
    await runner.query(
      `UPDATE attendance_mobile_punches SET validation_status='OVERRIDE_REJECTED' WHERE id=$1`,
      [review.id],
    );
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'ABSENT',
      punchStatus: 'MISSING_BOTH',
    });

    await addMobile('08:20', 'CHECK_IN', 'APPROVED');
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'PRESENT',
      punchStatus: 'IN_PROGRESS',
      arrivalStatus: 'LATE',
    });
    jest.setSystemTime(at(today, '17:20'));
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'PRESENT',
      punchStatus: 'MISSING_CHECK_OUT',
    });

    await addMobile('16:55', 'CHECK_OUT', 'APPROVED');
    await cron.runIncrementalProcessing();
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      primaryStatus: 'PRESENT',
      punchStatus: 'COMPLETE',
      arrivalStatus: 'LATE',
      departureStatus: 'EARLY_DEPARTURE',
      attendanceStatus: 'LATE_AND_EARLY_DEPARTURE',
    });
    const counts = await summaries.countDailySummariesByStatus(companyId, {
      from_date: today,
      to_date: today,
    });
    expect(counts).toMatchObject({
      total: 1,
      dimensions: {
        primary: { PRESENT: 1 },
        punch: { COMPLETE: 1 },
        arrival: { LATE: 1 },
        departure: { EARLY_DEPARTURE: 1 },
      },
    });
    expect(
      await runner.manager
        .getRepository(AttendanceProcessedEvent)
        .countBy({ companyId }),
    ).toBe(3);

    const [reviewer] = await runner.query<{ id: number }[]>(
      `INSERT INTO users (user_no,first_name,last_name,phone,email,password)
       VALUES ('ATT-CLOCK-1','Clock','Reviewer','+255700222149','attendance-clock@example.test','test') RETURNING id`,
    );
    const [membership] = await runner.query<{ id: number }[]>(
      'INSERT INTO company_users (company_id,user_id) VALUES ($1,$2) RETURNING id',
      [companyId, reviewer.id],
    );
    const correctedCheckIn = at(today, '08:00');
    await summaries.upsertAdjustment(
      companyId,
      employeeId,
      today,
      {
        check_in_at: correctedCheckIn.toISOString(),
        notes: 'Approved correction to the recorded arrival',
      },
      membership.id,
    );
    await addMobile('08:25', 'CHECK_IN', 'APPROVED');
    await cron.runIncrementalProcessing();
    expect(await rowFor(today)).toMatchObject({
      checkInAt: correctedCheckIn,
      isAdjusted: true,
      punchStatus: 'COMPLETE',
      arrivalStatus: 'ON_TIME',
    });
  });
});
