import { randomUUID } from 'node:crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import { PostgresAdvisoryLockService } from '../src/common/database/postgres-advisory-lock.service';
import { AttendanceDevice } from '../src/modules/access-control/attendance-devices/entities/attendance-device.entity';
import { EmployeeDeviceAssignment } from '../src/modules/access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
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
import { ActionItem } from '../src/modules/hr/action-inbox/entities/action-item.entity';
import { LeaveRequest } from '../src/modules/hr/leave/entities/leave-request.entity';
import { LeaveType } from '../src/modules/hr/leave/entities/leave-type.entity';
import { OfficialDutyAssignment } from '../src/modules/hr/official-duty/entities/official-duty-assignment.entity';
import { HrAlertSchedulerService } from '../src/modules/hr/notifications/hr-alert-scheduler.service';
import { DailyActivityReport } from '../src/modules/hr/work-activities/entities/daily-activity.entities';
import { FieldVisit } from '../src/modules/hr/work-activities/entities/field-visit.entities';
import { AppNotification } from '../src/modules/notifications/entities/app-notification.entity';
import { NotificationDelivery } from '../src/modules/notifications/entities/notification-delivery.entity';
import { NotificationOutboxEvent } from '../src/modules/notifications/entities/notification-outbox-event.entity';
import { NotificationChannelEnum } from '../src/modules/notifications/enums/notification-channel.enum';
import {
  CreateNotificationInput,
  NotificationOrchestratorService,
} from '../src/modules/notifications/notification-orchestrator.service';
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
  const addMobile = (
    time: string,
    type: string,
    status: string,
    person = employeeId,
    date = today,
  ) =>
    runner.query<{ id: number }[]>(
      `INSERT INTO attendance_mobile_punches (company_id,employee_id,policy_set_id,punch_type,punch_time,attendance_date,client_request_id,validation_status,payload_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7::uuid,$8,($7::uuid)::text) RETURNING id`,
      [
        companyId,
        person,
        policyId,
        type,
        at(date, time),
        date,
        randomUUID(),
        status,
      ],
    );

  const insertId = async (sql: string, values: unknown[]) => {
    const [row] = await runner.query<{ id: number }[]>(sql, values);
    return row.id;
  };

  const addMember = async (label: string) => {
    const userId = await insertId(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password)
       VALUES ($1, $2, 'Fixture', $3, $4, 'unused') RETURNING id`,
      [
        `A${randomUUID().slice(0, 12)}`,
        label,
        `+${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 1e8)}`,
        `${randomUUID()}@example.test`,
      ],
    );
    return insertId(
      `INSERT INTO company_users (company_id,user_id) VALUES ($1,$2) RETURNING id`,
      [companyId, userId],
    );
  };

  const addEmployee = async (
    number: string,
    branchId: number,
    hasAccount = true,
  ) => {
    const memberId = hasAccount ? await addMember(number) : null;
    const id = await insertId(
      `INSERT INTO employees (company_id, company_user_id, employee_no, first_name, last_name,
                              gender, version, employment_status, hire_date, primary_branch_id)
       VALUES ($1,$2,$3,$3,'Staff','male',1,'active',$4,$5) RETURNING id`,
      [companyId, memberId, number, previousDay, branchId],
    );
    return { id, number, memberId };
  };

  const addBranch = (name: string) =>
    insertId(
      `INSERT INTO branches (company_id,name) VALUES ($1,$2) RETURNING id`,
      [companyId, name],
    );

  const addDevice = (branch: number, status: string) =>
    insertId(
      `INSERT INTO attendance_devices (company_id, branch_id,device_name, device_code, ip_address, api_username, api_password, status)
     VALUES ($1,$2,'Reader',$3,'127.0.0.1','fixture','unused',$4) RETURNING id`,
      [companyId, branch, randomUUID(), status],
    );

  const addAssignment = (
    device: number,
    number: string,
    person: number | null,
    enabled = true,
    status = 'SYNCED',
  ) =>
    insertId(
      `INSERT INTO employee_device_assignments (company_id,device_id,employee_no,employee_id,valid_enabled,sync_status,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [
        companyId,
        device,
        number,
        person,
        enabled,
        status,
        at(previousDay, '06:00'),
      ],
    );

  const addBranchHr = async (
    name: string,
    branch: number,
    expiresOn?: string,
  ) => {
    const membership = await addMember(name);
    const role = await insertId(
      `INSERT INTO roles (company_id,name,display_name) VALUES ($1,$2,$2) RETURNING id`,
      [companyId, name],
    );
    for (const permission of [
      'hr_notifications:receive',
      'attendance_summaries:read',
    ]) {
      await runner.query(
        `INSERT INTO permissions (name,display_name)
        VALUES ($1,$1) ON CONFLICT (name) DO NOTHING`,
        [permission],
      );
      await runner.query(
        `INSERT INTO permission_role ("rolesId","permissionsId") SELECT $1,id FROM permissions WHERE name=$2`,
        [role, permission],
      );
    }
    await runner.query(
      `INSERT INTO company_user_roles (company_user_id,role_id,scope_type,scope_ids,valid_to)
      VALUES ($1,$2,'branch',ARRAY[$3]::int[],$4)`,
      [membership, role, branch, expiresOn ?? null],
    );
    return membership;
  };

  const runHrAlertScan = () => {
    const manager = runner.manager;
    const repo = manager.getRepository.bind(manager);
    const orchestrator = new NotificationOrchestratorService(
      repo(AppNotification),
      repo(CompanyUser),
      repo(NotificationDelivery),
      repo(NotificationOutboxEvent),
      {} as never,
      {
        filterEnabledChannels: (
          _id: number,
          _type: string,
          channels: NotificationChannelEnum[],
        ) => channels,
      } as never,
      {
        resolveEnabledChannels: ({
          channels,
        }: {
          channels: NotificationChannelEnum[];
        }) => ({ enabledChannels: channels, disabledChannels: [] }),
      } as never,
      {} as never,
      {
        resolveRule: () => ({
          enabled: true,
          channels: Object.values(NotificationChannelEnum),
        }),
        renderTemplate: () => null,
      } as never,
    );
    const scheduler = new HrAlertSchedulerService(
      repo(AttendanceDailySummary),
      repo(DailyActivityReport),
      repo(FieldVisit),
      repo(ActionItem),
      repo(Employee),
      {
        createAndPush: (input: CreateNotificationInput) =>
          orchestrator.create(input, manager),
      } as never,
      {
        runWithLock: async (_key: string, run: () => Promise<void>) => ({
          acquired: true,
          result: await run(),
        }),
      } as never,
    );
    return scheduler.runHourlyAlertScan();
  };

  const attendanceNotices = () =>
    runner.manager
      .getRepository(AppNotification)
      .findBy({ company_id: companyId, related_module: 'attendance' });

  it('alerts linked staff and summarizes a branch with no devices once, including staff without accounts', async () => {
    const readerBranch = await addBranch('Reader branch');
    const manualBranch = await addBranch('Manual branch');
    const reader = await addDevice(readerBranch, 'ACTIVE');
    const offline = await addDevice(readerBranch, 'OFFLINE');
    const linked = await addEmployee('Linked', readerBranch);
    const offlineEmployee = await addEmployee('Offline', readerBranch);
    const unlinked = await addEmployee('Unlinked', manualBranch);
    const noAccount = await addEmployee('NoAccount', manualBranch, false);
    const manager = await addEmployee('Manager', manualBranch);
    await runner.manager
      .getRepository(Employee)
      .update(unlinked.id, { reports_to: manager.id });
    const hr = await addBranchHr('Manual HR', manualBranch);
    const readerHr = await addBranchHr('Other branch HR', readerBranch);
    await addBranchHr(
      'Expired HR',
      manualBranch,
      addDaysToDateOnly(previousDay, -7),
    );
    await addAssignment(reader, linked.number, linked.id);
    await addAssignment(offline, offlineEmployee.number, offlineEmployee.id);

    jest.setSystemTime(at(today, '10:00'));
    for (const person of [linked, offlineEmployee, unlinked, noAccount]) {
      await summaries.recomputeForEmployeeDate(
        companyId,
        person.id,
        previousDay,
        false,
      );
      expect(
        await runner.manager
          .getRepository(AttendanceDailySummary)
          .findOneByOrFail({
            employeeId: person.id,
            attendanceDate: previousDay,
          }),
      ).toMatchObject({
        attendanceStatus: 'ABSENT',
        punchStatus: 'MISSING_BOTH',
      });
    }
    await runHrAlertScan();
    await runHrAlertScan();

    const notices = await attendanceNotices();
    expect(notices).toHaveLength(4);
    for (const employee of [linked, offlineEmployee]) {
      const [notice] = notices.filter(
        (row) => row.receiver_company_user_id === employee.memberId,
      );
      expect(notice.event_key).toBe('attendance.missing');
      const deliveries = await runner.manager
        .getRepository(NotificationDelivery)
        .findBy({ notificationId: notice.id });
      expect(deliveries.map((delivery) => delivery.channel)).toEqual(
        expect.arrayContaining(['IN_APP', 'EMAIL', 'SMS', 'PUSH']),
      );
    }
    const [digest] = notices.filter(
      (row) => row.receiver_company_user_id === hr,
    );
    expect(digest).toMatchObject({
      branch_id: manualBranch,
      action_url: '/dashboard/attendance/daily-summaries',
      delivery_channel: 'IN_APP',
    });
    expect(digest.message.split('\n')).toEqual([
      `Unlinked Staff (Unlinked) · ${previousDay} · Not linked to a device`,
      `NoAccount Staff (NoAccount) · ${previousDay} · Not linked to a device`,
    ]);

    expect(
      notices
        .find((row) => row.receiver_company_user_id === readerHr)
        ?.message.split('\n'),
    ).toEqual([
      `Linked Staff (Linked) · ${previousDay} · No punches`,
      `Offline Staff (Offline) · ${previousDay} · No punches`,
    ]);

    const added = await addEmployee('LateSummary', manualBranch);
    await summaries.recomputeForEmployeeDate(
      companyId,
      added.id,
      previousDay,
      false,
    );
    await runHrAlertScan();
    expect(await attendanceNotices()).toHaveLength(4);
    expect(
      (
        await runner.manager
          .getRepository(AppNotification)
          .findOneByOrFail({ id: digest.id })
      ).message,
    ).toContain('LateSummary Staff (LateSummary)');
  });

  it('routes disabled, removed and incomplete punches to HR and only alerts a newly linked employee for a new date', async () => {
    const branch = await addBranch('Mixed branch');
    const reader = await addDevice(branch, 'ACTIVE');
    const inactiveReader = await addDevice(branch, 'INACTIVE');
    const disabled = await addEmployee('Disabled', branch);
    const removed = await addEmployee('Removed', branch);
    const inactive = await addEmployee('InactiveReader', branch);
    const linkedLater = await addEmployee('LinkedLater', branch);
    const missingIn = await addEmployee('MissingIn', branch);
    const missingOut = await addEmployee('MissingOut', branch);
    const linkedMissingOut = await addEmployee('LinkedMissingOut', branch);
    const hr = await addBranchHr('Mixed HR', branch);
    await addAssignment(reader, disabled.number, disabled.id, false);
    await addAssignment(reader, removed.number, removed.id, true, 'REMOVED');
    await runner.query(
      `INSERT INTO employee_device_identities (company_id,device_id,employee_no,employee_id) VALUES ($1,$2,$3,$4)`,
      [companyId, reader, removed.number, removed.id],
    );
    await addAssignment(inactiveReader, inactive.number, inactive.id);
    await addAssignment(reader, linkedMissingOut.number, linkedMissingOut.id);
    const imported = await addAssignment(reader, linkedLater.number, null);

    jest.setSystemTime(at(today, '10:00'));
    await addMobile(
      '17:00',
      'CHECK_OUT',
      'APPROVED',
      missingIn.id,
      previousDay,
    );
    await addMobile(
      '08:00',
      'CHECK_IN',
      'APPROVED',
      missingOut.id,
      previousDay,
    );
    await addMobile(
      '08:00',
      'CHECK_IN',
      'APPROVED',
      linkedMissingOut.id,
      previousDay,
    );
    for (const person of [
      disabled,
      removed,
      inactive,
      linkedLater,
      missingIn,
      missingOut,
      linkedMissingOut,
    ]) {
      await summaries.recomputeForEmployeeDate(
        companyId,
        person.id,
        previousDay,
        false,
      );
    }
    const partials = await runner.manager
      .getRepository(AttendanceDailySummary)
      .findBy({ companyId, attendanceDate: previousDay });
    expect(
      partials.find((row) => row.employeeId === missingIn.id)?.punchStatus,
    ).toBe('MISSING_CHECK_IN');
    expect(
      partials.find((row) => row.employeeId === missingOut.id)?.punchStatus,
    ).toBe('MISSING_CHECK_OUT');
    await runHrAlertScan();
    const firstNotices = await attendanceNotices();
    expect(firstNotices).toHaveLength(2);
    expect(firstNotices).toContainEqual(
      expect.objectContaining({
        receiver_company_user_id: linkedMissingOut.memberId,
        event_key: 'attendance.missing_check_out',
      }),
    );
    const digest = firstNotices.find(
      (notice) => notice.receiver_company_user_id === hr,
    )!;
    expect(digest.message.split('\n')).toHaveLength(7);
    expect(digest.message).toContain(
      `LinkedMissingOut Staff (LinkedMissingOut) · ${previousDay} · Missing check-out`,
    );

    await runner.query(
      `UPDATE employee_device_assignments SET employee_id=$1 WHERE id=$2`,
      [linkedLater.id, imported],
    );
    await runner.query(
      `INSERT INTO employee_device_identities (company_id,device_id,employee_no,employee_id,created_at)
      VALUES ($1,$2,$3,$4,$5)`,
      [
        companyId,
        reader,
        linkedLater.number,
        linkedLater.id,
        at(today, '09:00'),
      ],
    );
    jest.setSystemTime(at(addDaysToDateOnly(today, 1), '09:00'));
    await summaries.recomputeForEmployeeDate(
      companyId,
      linkedLater.id,
      today,
      false,
    );
    await runner.manager
      .getRepository(AttendanceDailySummary)
      .update(
        { employeeId: linkedMissingOut.id, attendanceDate: previousDay },
        { attendanceStatus: 'ABSENT', punchStatus: null },
      );
    await runHrAlertScan();
    await runHrAlertScan();
    const notices = await attendanceNotices();
    // HR also gets a separate list for the newly linked employee's date.
    expect(notices).toHaveLength(4);
    expect(
      notices.filter(
        (row) => row.receiver_company_user_id === linkedLater.memberId,
      ),
    ).toMatchObject([
      { event_key: 'attendance.missing', metadata: { attendance_date: today } },
    ]);
  });

  it('lists late staff for HR and alerts each employee once with the right wording', async () => {
    const branch = await addBranch('Late branch');
    const reader = await addDevice(branch, 'ACTIVE');
    const late = await addEmployee('Late', branch);
    const halfDay = await addEmployee('HalfDay', branch);
    const absent = await addEmployee('TooLate', branch);
    const onTime = await addEmployee('OnTime', branch);
    const hr = await addBranchHr('Late HR', branch);
    jest.setSystemTime(at(today, '10:00'));
    const rows = runner.manager.getRepository(AttendanceDailySummary);
    for (const [person, attendanceStatus, lateMinutes, time] of [
      [late, 'LATE', 25, '08:25'],
      [halfDay, 'HALF_DAY', 200, '11:20'],
      [absent, 'ABSENT', 300, '13:00'],
      [onTime, 'PRESENT', 0, '08:00'],
    ] as const) {
      await addAssignment(reader, person.number, person.id);
      await summaries.recomputeForEmployeeDate(
        companyId,
        person.id,
        previousDay,
        false,
      );
      await rows.update(
        { employeeId: person.id, attendanceDate: previousDay },
        {
          attendanceStatus,
          lateMinutes,
          checkInAt: at(previousDay, time),
          punchStatus: 'COMPLETE' as never,
        },
      );
    }

    await runHrAlertScan();
    // An early exit recorded later must not repeat the late alert.
    await rows.update(
      { employeeId: late.id, attendanceDate: previousDay },
      { attendanceStatus: 'LATE_AND_EARLY_DEPARTURE' },
    );
    await runHrAlertScan();

    const notices = await attendanceNotices();
    const sentTo = (memberId: number | null) =>
      notices.filter((row) => row.receiver_company_user_id === memberId);
    expect(sentTo(late.memberId)).toMatchObject([
      { event_key: 'attendance.late' },
    ]);
    expect(sentTo(halfDay.memberId)).toMatchObject([
      { event_key: 'attendance.late' },
    ]);
    expect(sentTo(absent.memberId)).toMatchObject([
      {
        event_key: 'attendance.absent_after_check_in',
        message: expect.stringContaining('You checked in at 13:00') as string,
      },
    ]);
    expect(sentTo(onTime.memberId)).toEqual([]);

    const hrNotices = sentTo(hr);
    expect(hrNotices).toHaveLength(2);
    expect(
      hrNotices
        .find((row) => row.title === 'Late arrivals · Late branch')
        ?.message.split('\n'),
    ).toEqual([
      `Late Staff (Late) · ${previousDay} · 25 min late, checked in at 08:25`,
      `HalfDay Staff (HalfDay) · ${previousDay} · 200 min late, checked in at 11:20, counted half day`,
      `TooLate Staff (TooLate) · ${previousDay} · 300 min late, checked in at 13:00, counted absent`,
    ]);
    expect(
      hrNotices.find((row) => row.title === 'Missing attendance · Late branch')
        ?.message,
    ).toBe(
      `TooLate Staff (TooLate) · ${previousDay} · Counted absent, checked in at 13:00`,
    );
  });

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
