import { EntityTarget, ObjectLiteral, QueryRunner, Repository } from 'typeorm';
import { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { AppDataSource } from '../src/database/data-source';
import { AttendanceDevice } from '../src/modules/access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceHoliday } from '../src/modules/hr/attendance/holidays/entities/holiday.entity';
import { AttendanceCheckpoint } from '../src/modules/hr/attendance/checkpoints/entities/attendance-checkpoint.entity';
import { AttendanceGeofence } from '../src/modules/hr/attendance/geofences/entities/attendance-geofence.entity';
import { HolidayGroup } from '../src/modules/hr/attendance/holidays/entities/holiday-group.entity';
import { AttendancePoliciesService } from '../src/modules/hr/attendance/policies/attendance-policies.service';
import { AttendancePolicy } from '../src/modules/hr/attendance/policies/entities/attendance-policy.entity';
import { AttendanceReviewQueueService } from '../src/modules/hr/attendance/processing/attendance-review-queue.service';
import { AttendanceScheduleCalendarService } from '../src/modules/hr/attendance/processing/attendance-schedule-calendar.service';
import { AttendanceScheduleResolverService } from '../src/modules/hr/attendance/processing/attendance-schedule-resolver.service';
import { AttendanceScopeAssignmentsService } from '../src/modules/hr/attendance/processing/attendance-scope-assignments.service';
import { EmployeeDeviceIdentity } from '../src/modules/hr/attendance/processing/entities/employee-device-identity.entity';
import { TimetableScheduleGenerationService } from '../src/modules/hr/attendance/processing/timetable-schedule-generation.service';
import { WorkforceConfigurationVersionsService } from '../src/modules/hr/attendance/processing/workforce-configuration-versions.service';
import { WorkforceOrganizationService } from '../src/modules/hr/attendance/processing/workforce-organization.service';
import { WorkforceWorkingTimeController } from '../src/modules/hr/attendance/processing/workforce-working-time.controller';
import { WorkforceOverridesService } from '../src/modules/hr/attendance/processing/workforce-overrides.service';
import { AttendanceSetupCompletionService } from '../src/modules/hr/attendance/setup/attendance-setup-completion.service';
import { AttendanceWifiNetwork } from '../src/modules/hr/attendance/wifi-networks/entities/attendance-wifi-network.entity';
import { AttendanceCompanyConfigService } from '../src/modules/hr/attendance/shared/attendance-company-config.service';
import { ShiftAssignment } from '../src/modules/hr/attendance/shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftRotationGroup } from '../src/modules/hr/attendance/shift/shift-rotation-groups/entities/shift-rotation-group.entity';
import { ShiftRotationRule } from '../src/modules/hr/attendance/shift/shift-rotation-rules/entities/shift-rotation-rule.entity';
import { Shift } from '../src/modules/hr/attendance/shift/shifts/entities/shift.entity';
import { ShiftTypeEnum } from '../src/modules/hr/attendance/shift/shifts/enums/shift-type.enum';
import { ShiftsService } from '../src/modules/hr/attendance/shift/shifts/shifts.service';
import { EmployeeTimetable } from '../src/modules/hr/attendance/timetable/employee-timetables/entities/employee-timetable.entity';
import { TimetableDayShiftOption } from '../src/modules/hr/attendance/timetable/timetable-days/entities/timetable-day-shift-option.entity';
import { TimetableDay } from '../src/modules/hr/attendance/timetable/timetable-days/entities/timetable-day.entity';
import { TimetableHolidayRule } from '../src/modules/hr/attendance/timetable/timetable-holiday-rules/entities/timetable-holiday-rule.entity';
import { TimetableRotationRule } from '../src/modules/hr/attendance/timetable/timetable-rotation-rules/entities/timetable-rotation-rule.entity';
import { TimetableRotation } from '../src/modules/hr/attendance/timetable/timetable-rotations/entities/timetable-rotation.entity';
import { Timetable } from '../src/modules/hr/attendance/timetable/timetables/entities/timetable.entity';
import { Branch } from '../src/modules/hr/branches/entities/branch.entity';
import { Department } from '../src/modules/hr/departments/entities/department.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';

describe('Attendance setup against PostgreSQL', () => {
  let runner: QueryRunner;
  let versions: WorkforceConfigurationVersionsService;
  let shifts: ShiftsService;
  let policies: AttendancePoliciesService;
  let resolver: AttendanceScheduleResolverService;
  let calendar: AttendanceScheduleCalendarService;
  let assignments: AttendanceScopeAssignmentsService;
  let queue: AttendanceReviewQueueService;
  let workingTime: WorkforceWorkingTimeController;
  let attachDevicePerson: jest.Mock;
  let accessibleEmployees: jest.Mock;
  let actor: AuthenticatedUser;
  let companyId: number;
  let employeeId: number;
  let colleagueId: number;
  let today: string;
  let tomorrow: string;
  const everyDay = [0, 1, 2, 3, 4, 5, 6];

  const repo = <Entity extends ObjectLiteral>(
    entity: EntityTarget<Entity>,
  ): Repository<Entity> => runner.manager.getRepository(entity);
  const insert = async (sql: string, values: unknown[]) =>
    ((await runner.query(sql, values)) as { id: number }[])[0].id;
  const shiftInput = (code: string) => ({
    name: `Shift ${code}`,
    code,
    shift_type: ShiftTypeEnum.FIXED,
    start_time: '08:00',
    end_time: '17:00',
    expected_work_minutes: 480,
    minimum_work_minutes: 0,
    half_day_minutes: 240,
  });

  beforeAll(async () => {
    const databaseName = process.env.DB_NAME;
    if (databaseName !== 'hrms_e2e' && !databaseName?.endsWith('_test_db'))
      throw new Error('Use a migrated attendance test database.');
    await AppDataSource.initialize();
  });

  beforeEach(async () => {
    runner = AppDataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    const dataSource = {
      manager: runner.manager,
      driver: AppDataSource.driver,
      transaction: runner.manager.transaction.bind(runner.manager),
      query: runner.manager.query.bind(runner.manager),
    } as never;
    accessibleEmployees = jest.fn().mockResolvedValue(null);
    const access = { getAccessibleEmployeeIds: accessibleEmployees } as never;
    const organization = new WorkforceOrganizationService(dataSource);
    versions = new WorkforceConfigurationVersionsService(dataSource);
    assignments = new AttendanceScopeAssignmentsService(dataSource, access);
    shifts = new ShiftsService(
      repo(Shift),
      repo(Branch),
      repo(Department),
      versions,
    );
    policies = new AttendancePoliciesService(repo(AttendancePolicy), versions);
    resolver = new AttendanceScheduleResolverService(
      repo(Employee),
      repo(AttendanceDevice),
      repo(AttendanceHoliday),
      repo(ShiftAssignment),
      repo(ShiftRotationGroup),
      repo(ShiftRotationRule),
      repo(Timetable),
      repo(Shift),
      new TimetableScheduleGenerationService(
        repo(Employee),
        repo(EmployeeTimetable),
        repo(Timetable),
        repo(TimetableDay),
        repo(TimetableDayShiftOption),
        repo(TimetableHolidayRule),
        repo(AttendanceHoliday),
        repo(TimetableRotation),
        repo(TimetableRotationRule),
        versions,
        organization,
      ),
      new AttendanceCompanyConfigService(
        repo(AttendancePolicy),
        repo(Employee),
        versions,
      ),
      new WorkforceOverridesService(dataSource),
      assignments,
      versions,
      organization,
    );
    calendar = new AttendanceScheduleCalendarService(dataSource, resolver);
    workingTime = new WorkforceWorkingTimeController(
      dataSource,
      access,
      resolver,
      organization,
    );
    attachDevicePerson = jest.fn().mockResolvedValue({ id: 77 });
    queue = new AttendanceReviewQueueService(dataSource, access, {
      attachDevicePerson,
    } as never);

    companyId = await insert(
      `INSERT INTO companies (name,slug,metadata) VALUES ('Attendance Setup','attendance-setup-test','{"timezone":"Africa/Dar_es_Salaam"}') RETURNING id`,
      [],
    );
    const userId = await insert(
      `INSERT INTO users (user_no,first_name,last_name,phone,email,password)
       VALUES ('AT-SETUP','Setup','Admin','+255700222139','attendance-setup@example.test','test-fixture') RETURNING id`,
      [],
    );
    const memberId = await insert(
      'INSERT INTO company_users (company_id,user_id) VALUES ($1,$2) RETURNING id',
      [companyId, userId],
    );
    const addEmployee = (no: string, first: string) =>
      insert(
        `INSERT INTO employees (company_id,employee_no,first_name,last_name,gender,version,employment_status,hire_date)
         VALUES ($1,$2,$3,'Mushi','female',1,'active','2026-01-01') RETURNING id`,
        [companyId, no, first],
      );
    employeeId = await addEmployee('E0001', 'Neema');
    colleagueId = await addEmployee('E0002', 'Asha');
    actor = {
      id: userId,
      companyId,
      companyMembershipId: memberId,
      scope: 'company',
      permissions: [
        'shift_assignments:read',
        'shift_assignments:create',
        'attendance_processing:read',
        'attendance_processing:execute',
      ],
    } as AuthenticatedUser;
    [{ today, tomorrow }] = await runner.query(
      `SELECT workforce_company_today($1)::text AS today,(workforce_company_today($1)+1)::text AS tomorrow`,
      [companyId],
    );
  });

  afterEach(async () => {
    if (!runner) return;
    await runner.rollbackTransaction();
    await runner.release();
  });

  afterAll(async () => {
    if (AppDataSource.isInitialized) await AppDataSource.destroy();
  });

  const assign = (shiftId: number, from = today, employee = employeeId) =>
    assignments.create(actor, {
      scope_type: 'EMPLOYEE',
      scope_id: employee,
      shift_id: shiftId,
      working_days: everyDay,
      effective_from: from,
      reason: 'Assigned for the test',
    } as never);

  it('uses the policy for empty shift rules and keeps the values a shift sets', async () => {
    await policies.create(companyId, {
      name: 'Company policy',
      late_after_minutes: 30,
      half_day_after_minutes: 240,
      absent_after_minutes: 360,
      grace_period_minutes: 25,
      overtime_start_after_minutes: 45,
      max_overtime_minutes_per_day: 120,
      allow_early_checkin: false,
      is_active: true,
    });
    const inherits = await shifts.create(companyId, null, shiftInput('EMPTY'));
    const overrides = await shifts.create(companyId, null, {
      ...shiftInput('OWN'),
      late_after_minutes: 0,
      half_day_after_minutes: 120,
      absent_after_minutes: 180,
      grace_in_minutes: 5,
      allow_early_checkin: true,
      allow_overtime: false,
      max_overtime_minutes: 60,
    });
    await assign(inherits.id);
    await assign(overrides.id, today, colleagueId);

    expect(
      await resolver.resolveForDate(companyId, employeeId, today),
    ).toMatchObject({
      shiftId: inherits.id,
      lateAfterMinutes: 30,
      halfDayAfterMinutes: 240,
      absentAfterMinutes: 360,
      graceInMinutes: 25,
      overtimeStartAfterMinutes: 45,
      maxOvertimeMinutes: 120,
      allowEarlyCheckin: false,
      allowOvertime: true,
    });
    expect(
      await resolver.resolveForDate(companyId, colleagueId, today),
    ).toMatchObject({
      shiftId: overrides.id,
      lateAfterMinutes: 0,
      halfDayAfterMinutes: 120,
      absentAfterMinutes: 180,
      graceInMinutes: 5,
      maxOvertimeMinutes: 60,
      allowEarlyCheckin: true,
      allowOvertime: false,
    });

    // Clearing a value hands the rule back to the policy.
    await shifts.update(
      companyId,
      overrides.id,
      { half_day_after_minutes: null },
      actor.id,
    );
    expect(
      (await resolver.resolveForDate(companyId, colleagueId, today))
        .halfDayAfterMinutes,
    ).toBe(240);
  });

  it('starts an edit on its date, then writes it to the shift without losing other edits', async () => {
    const shift = await shifts.create(companyId, null, shiftInput('LATER'));
    const result = await shifts.update(
      companyId,
      shift.id,
      { start_time: '09:00', late_after_minutes: 15, effective_on: tomorrow },
      actor.id,
    );
    expect(result).toMatchObject({
      startTime: '08:00:00',
      scheduled_change: { effective_on: tomorrow },
    });
    const on = async (day: string) =>
      (await versions.find(companyId, 'SHIFT', shift.id, day))?.configuration
        ?.master;
    expect(await on(today)).toMatchObject({
      start_time: '08:00:00',
      late_after_minutes: null,
    });
    expect(await on(tomorrow)).toMatchObject({
      start_time: '09:00:00',
      late_after_minutes: 15,
    });
    expect(await versions.scheduledVersions(companyId, 'SHIFT')).toEqual([
      expect.objectContaining({
        configuration_id: shift.id,
        pending: true,
        changed_fields: { start_time: '09:00:00', late_after_minutes: 15 },
      }),
    ]);

    // A change made in the meantime must survive the scheduled one.
    await shifts.update(companyId, shift.id, { name: 'Renamed' }, actor.id);
    expect(await versions.applyDueEdits()).toBe(0);
    await runner.query(
      `UPDATE workforce_configuration_versions SET effective_on=$2
       WHERE configuration_id=$1 AND kind='SHIFT' AND changed_fields IS NOT NULL`,
      [shift.id, today],
    );
    expect(await versions.applyDueEdits()).toBe(1);
    expect(await versions.applyDueEdits()).toBe(0);
    expect(await shifts.findOne(companyId, shift.id)).toMatchObject({
      name: 'Renamed',
      startTime: '09:00:00',
      lateAfterMinutes: 15,
    });
    expect(await on(tomorrow)).toMatchObject({
      name: 'Renamed',
      start_time: '09:00:00',
    });
  });

  it('uses the newest version when version numbers gain a digit', async () => {
    const shift = await shifts.create(companyId, null, shiftInput('DIGITS'));
    for (const [id, name] of [
      [999999999, 'Older'],
      [1000000000, 'Newer'],
    ])
      await runner.query(
        `INSERT INTO workforce_configuration_versions (id,company_id,kind,configuration_id,effective_on,configuration)
         OVERRIDING SYSTEM VALUE VALUES ($1,$2,'SHIFT',$3,$4,jsonb_build_object('master',jsonb_build_object('name',$5::text)))`,
        [id, companyId, shift.id, today, name],
      );
    expect(
      (await versions.find(companyId, 'SHIFT', shift.id, today))?.configuration
        ?.master,
    ).toEqual({ name: 'Newer' });
  });

  it('rejects dated edits that cannot work and cancels ones that have not started', async () => {
    const shift = await shifts.create(companyId, null, shiftInput('RULES'));
    const save = (dto: object) =>
      shifts.update(companyId, shift.id, dto, actor.id);
    await expect(
      save({ end_time: '18:00', effective_on: '2026-01-01' }),
    ).rejects.toThrow('today or a later date');
    await expect(
      save({ name: 'New name', effective_on: tomorrow }),
    ).rejects.toThrow('change at once');
    await expect(save({ effective_on: tomorrow })).rejects.toThrow(
      'at least one value',
    );
    await save({ end_time: '16:00', effective_on: today });
    expect((await shifts.findOne(companyId, shift.id)).endTime).toBe(
      '16:00:00',
    );

    await save({ end_time: '18:00', effective_on: tomorrow });
    const [scheduled] = await versions.scheduledVersions(companyId, 'SHIFT');
    await versions.cancelScheduled(companyId, 'SHIFT', scheduled.id);
    expect(await versions.scheduledVersions(companyId, 'SHIFT')).toEqual([]);
    await expect(
      versions.cancelScheduled(companyId, 'SHIFT', scheduled.id),
    ).rejects.toThrow('already started');

    await save({ end_time: '18:00', effective_on: tomorrow });
    await shifts.remove(companyId, shift.id);
    expect(await versions.scheduledVersions(companyId, 'SHIFT')).toEqual([]);
  });

  it('schedules policy edits from a date', async () => {
    const policy = await policies.create(companyId, {
      name: 'Dated policy',
      late_after_minutes: 10,
      is_active: true,
    });
    expect(
      await policies.update(
        companyId,
        policy.id,
        {
          late_after_minutes: 20,
          overtime_rate_multiplier: 1,
          effective_on: tomorrow,
        },
        actor.id,
      ),
    ).toMatchObject({ late_after_minutes: 10 });
    const [scheduled] = await versions.scheduledVersions(companyId, 'POLICY');
    expect(scheduled.changed_fields).toEqual({ late_after_minutes: 20 });
  });

  it('shows the calendar as the resolver sees it', async () => {
    const firstDate = new Date(`${today}T00:00:00Z`);
    while ([0, 5, 6].includes(firstDate.getUTCDay())) {
      firstDate.setUTCDate(firstDate.getUTCDate() + 1);
    }
    const secondDate = new Date(firstDate);
    secondDate.setUTCDate(secondDate.getUTCDate() + 1);
    const first = firstDate.toISOString().slice(0, 10);
    const second = secondDate.toISOString().slice(0, 10);
    const shift = await shifts.create(companyId, null, shiftInput('CAL'));
    await assign(shift.id, second);
    const rows = await calendar.list(
      companyId,
      [employeeId, colleagueId],
      first,
      second,
    );
    expect(rows).toHaveLength(4);
    const cell = (employee: number, date: string) =>
      rows.find((row) => row.employee_id === employee && row.date === date);
    expect(cell(employeeId, first)).toMatchObject({ status: 'NONE' });
    expect(cell(employeeId, second)).toMatchObject({
      status: 'WORK',
      schedule_name: 'Shift CAL',
      starts_at: '08:00',
      ends_at: '17:00',
    });
    expect(cell(colleagueId, second)).toMatchObject({ status: 'NONE' });
  });

  it('lists extra shifts and on-call in company time for people in reach', async () => {
    const request = { user: actor } as never;
    expect(await workingTime.options(request)).toMatchObject({
      timezone: 'Africa/Dar_es_Salaam',
    });
    await workingTime.assign(request, {
      employee_id: employeeId,
      date: tomorrow,
      kind: 'ON_CALL',
      starts_at: `${tomorrow}T18:00:00+03:00`,
      ends_at: `${tomorrow}T21:30:00+03:00`,
      reason: 'Cover',
    });
    expect(await workingTime.listAll(request, today, tomorrow)).toEqual([
      expect.objectContaining({
        employee_name: 'Neema Mushi',
        start_time: '18:00',
        end_time: '21:30',
      }),
    ]);
    accessibleEmployees.mockResolvedValue([colleagueId]);
    expect(await workingTime.listAll(request, today, tomorrow)).toEqual([]);
  });

  it('replaces an older direct assignment and keeps scoped HR to their own people', async () => {
    const [first, second] = [
      await shifts.create(companyId, null, shiftInput('ONE')),
      await shifts.create(companyId, null, shiftInput('TWO')),
    ];
    await repo(ShiftAssignment).save({
      companyId,
      employeeId,
      shiftId: first.id,
      effectiveFrom: '2026-01-05',
    });
    accessibleEmployees.mockResolvedValue([employeeId]);
    const dto = {
      scope_type: 'EMPLOYEE',
      scope_id: employeeId,
      shift_id: second.id,
      working_days: everyDay,
      effective_from: today,
      reason: 'New hours',
      supersede_open_assignment: true,
    };
    await assignments.create(actor, dto as never);
    expect(
      (await resolver.resolveForDate(companyId, employeeId, today)).shiftId,
    ).toBe(second.id);
    await expect(
      assignments.create(actor, { ...dto, scope_id: colleagueId } as never),
    ).rejects.toThrow('employees you manage');
    await expect(
      assignments.create(actor, {
        ...dto,
        scope_type: 'COMPANY',
        scope_id: undefined,
      } as never),
    ).rejects.toThrow('employees you manage');
    const options = await assignments.options(actor);
    expect(options).toMatchObject({ company_wide: false });
    expect(await assignments.list(actor)).toHaveLength(2);
  });

  it('counts any schedule assignment as finished setup', async () => {
    await policies.create(companyId, {
      name: 'Company policy',
      is_active: true,
    });
    const setup = new AttendanceSetupCompletionService(
      repo(AttendancePolicy),
      repo(Timetable),
      repo(AttendanceCheckpoint),
      repo(AttendanceGeofence),
      repo(AttendanceWifiNetwork),
      repo(HolidayGroup),
    );
    expect(JSON.stringify(await setup.getStatus(companyId))).toContain(
      'SCHEDULE_SOURCE_MISSING',
    );
    const shift = await shifts.create(companyId, null, shiftInput('SETUP'));
    await assignments.create(actor, {
      scope_type: 'COMPANY',
      shift_id: shift.id,
      effective_from: today,
      reason: 'Everyone',
    } as never);
    expect(JSON.stringify(await setup.getStatus(companyId))).toContain(
      'SCHEDULE_SOURCE_FOUND',
    );
  });

  it('groups unlinked punches by person, suggests a match and links them once', async () => {
    const deviceId = await insert(
      `INSERT INTO attendance_devices (company_id,device_name,device_code,ip_address,api_username,api_password)
       VALUES ($1,'Main gate','GATE-SETUP-TEST','10.0.0.9','reader','test-fixture') RETURNING id`,
      [companyId],
    );
    await runner.query(
      `INSERT INTO employee_device_assignments (company_id,device_id,employee_no,employee_name)
       VALUES ($1,$2,'41','Neema Mushi')`,
      [companyId, deviceId],
    );
    for (const [index, no] of ['41', '41', '52'].entries())
      await runner.query(
        `INSERT INTO attendance_processed_events (company_id,device_id,employee_no,source_id,source_key,event_time,attendance_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          companyId,
          deviceId,
          no,
          900000 + index,
          `setup-test:${index}`,
          `2026-02-0${index + 2}T08:00:00`,
          `2026-02-0${index + 2}`,
        ],
      );

    expect(await queue.counts(actor)).toMatchObject({ unlinked_people: 2 });
    const { people } = await queue.unlinkedPeople(actor);
    expect(people).toEqual([
      expect.objectContaining({
        employee_no: '41',
        person_name: 'Neema Mushi',
        punches: 2,
        first_date: '2026-02-02',
        last_date: '2026-02-03',
        suggested_employee_id: employeeId,
      }),
      expect.objectContaining({
        employee_no: '52',
        suggested_employee_id: null,
      }),
    ]);

    expect(
      await queue.link(actor, {
        device_id: deviceId,
        employee_no: '41',
        employee_id: employeeId,
      }),
    ).toMatchObject({ punches: 2, job_id: 77 });
    expect(attachDevicePerson).toHaveBeenCalledWith(
      expect.objectContaining({
        dateFrom: '2026-02-02',
        dateTo: '2026-02-03',
        rebuildSummaries: true,
      }),
    );
    expect(
      await repo(EmployeeDeviceIdentity).findOneBy({ companyId, deviceId }),
    ).toMatchObject({ employeeId, employeeNo: '41' });
    await expect(
      queue.link(actor, {
        device_id: deviceId,
        employee_no: '41',
        employee_id: colleagueId,
      }),
    ).rejects.toThrow('another employee');
    accessibleEmployees.mockResolvedValue([employeeId]);
    await expect(queue.unlinkedPeople(actor)).rejects.toThrow('Company-wide');
  });
});
