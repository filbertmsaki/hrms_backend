import { DataSource, QueryRunner } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { AttendancePeriodsService } from '../src/modules/hr/attendance/processing/attendance-periods.service';
import { AttendancePunchImportService } from '../src/modules/hr/attendance/processing/attendance-punch-import.service';
import { AttendanceScheduleResolverService } from '../src/modules/hr/attendance/processing/attendance-schedule-resolver.service';
import { AttendanceScopeAssignmentsService } from '../src/modules/hr/attendance/processing/attendance-scope-assignments.service';
import { WorkforceConfigurationVersionsService } from '../src/modules/hr/attendance/processing/workforce-configuration-versions.service';
import { WorkforceOverridesService } from '../src/modules/hr/attendance/processing/workforce-overrides.service';
import { WorkforceOrganizationService } from '../src/modules/hr/attendance/processing/workforce-organization.service';
import { WorkforceWorkingTimeController } from '../src/modules/hr/attendance/processing/workforce-working-time.controller';
import { WorkforceAssignmentOrigin } from '../src/modules/hr/attendance/processing/dtos/create-attendance-scope-assignment.dto';
import { AttendanceAssignmentDomainService } from '../src/modules/hr/attendance/shared/attendance-assignment-domain.service';
import { writeWorkforceAssignment } from '../src/modules/hr/attendance/shared/write-workforce-assignment';
import { ShiftAssignment } from '../src/modules/hr/attendance/shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftAssignmentsService } from '../src/modules/hr/attendance/shift/shift-assignments/shift-assignments.service';
import { ShiftRotationGroup } from '../src/modules/hr/attendance/shift/shift-rotation-groups/entities/shift-rotation-group.entity';
import { Shift } from '../src/modules/hr/attendance/shift/shifts/entities/shift.entity';
import { EmployeeTimetable } from '../src/modules/hr/attendance/timetable/employee-timetables/entities/employee-timetable.entity';
import { EmployeeTimetableStatusEnum } from '../src/modules/hr/attendance/timetable/employee-timetables/enums/employee-timetable-status.enum';
import { EmployeeTimetablesService } from '../src/modules/hr/attendance/timetable/employee-timetables/employee-timetables.service';
import { Timetable } from '../src/modules/hr/attendance/timetable/timetables/entities/timetable.entity';
import { AttendanceRotationService } from '../src/modules/hr/attendance/schedules/attendance-rotation.service';
import { AttendanceScheduleAuditService } from '../src/modules/hr/attendance/schedules/attendance-schedule-audit.service';
import { AttendanceScheduleAuditLog } from '../src/modules/hr/attendance/schedules/entities/attendance-schedule-audit-log.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { HrAccessService } from '../src/modules/hr/shared/hr-access.service';
import { EnrollmentReadinessService } from '../src/modules/hr/payroll/services/enrollment-readiness.service';
import type { ResolvedSalaryStructure } from '../src/modules/hr/payroll/services/salary-structures.service';

describe('Attendance closing and import against PostgreSQL', () => {
  let runner: QueryRunner;
  let periods: AttendancePeriodsService;
  let imports: AttendancePunchImportService;
  let assignments: AttendanceScopeAssignmentsService;
  let versions: WorkforceConfigurationVersionsService;
  let overrides: WorkforceOverridesService;
  let rotations: AttendanceRotationService;
  let workingTime: WorkforceWorkingTimeController;
  let rotationAccess: {
    getAccessibleEmployeeIds: jest.Mock;
    getAccessibleBranchIds: jest.Mock;
    getAccessibleDepartmentIds: jest.Mock;
  };
  let actor: AuthenticatedUser;
  let employeeId: number;
  const day = '2026-01-05';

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
    const customDataSource = {
      manager: runner.manager,
      transaction: runner.manager.transaction.bind(runner.manager),
      query: runner.manager.query.bind(runner.manager),
    } as unknown as DataSource;
    rotationAccess = {
      getAccessibleEmployeeIds: jest.fn().mockResolvedValue(null),
      getAccessibleBranchIds: jest.fn().mockResolvedValue([]),
      getAccessibleDepartmentIds: jest.fn().mockResolvedValue([]),
    };
    const access = rotationAccess as unknown as HrAccessService;
    periods = new AttendancePeriodsService(customDataSource, access);
    imports = new AttendancePunchImportService(customDataSource, access);
    assignments = new AttendanceScopeAssignmentsService(
      customDataSource,
      access,
    );
    versions = new WorkforceConfigurationVersionsService(customDataSource);
    overrides = new WorkforceOverridesService(customDataSource);
    const schedule = (employeeId: number, date: string) => ({
      scheduleDate: date,
      employeeId,
      source: 'COMPANY_DEFAULT_TIMETABLE',
      isOffDay: false,
      isHoliday: false,
      scheduleStartAt: new Date(`${date}T06:00:00Z`),
      scheduleEndAt: new Date(`${date}T10:00:00Z`),
    });
    const resolver = {
      resolveForDate: (_company: number, employee: number, date: string) =>
        Promise.resolve(schedule(employee, date)),
      resolveForDateRange: (
        _company: number,
        employee: number,
        dates: string[],
      ) => Promise.resolve(dates.map((date) => schedule(employee, date))),
    } as unknown as AttendanceScheduleResolverService;
    rotations = new AttendanceRotationService(
      customDataSource,
      resolver,
      new AttendanceScheduleAuditService(
        runner.manager.getRepository(AttendanceScheduleAuditLog),
      ),
      access,
    );
    workingTime = new WorkforceWorkingTimeController(
      customDataSource,
      access,
      resolver,
      new WorkforceOrganizationService(customDataSource),
    );
    const [company] = await runner.query(
      `INSERT INTO companies (name, slug) VALUES ('Attendance Test', 'attendance-close-test') RETURNING id`,
    );
    const [user] =
      await runner.query(`INSERT INTO users (user_no, first_name, last_name, phone, email, password)
        VALUES ('AT-TEST', 'Attendance', 'Reviewer', '+255700222137', 'attendance-close@example.test', 'test-fixture') RETURNING id`);
    const [member] = await runner.query(
      'INSERT INTO company_users (company_id, user_id) VALUES ($1, $2) RETURNING id',
      [company.id, user.id],
    );
    const [employee] = await runner.query(
      `INSERT INTO employees
        (company_id, employee_no, first_name, last_name, gender, version, employment_status, hire_date)
        VALUES ($1, 'E0001', 'Test', 'Employee', 'male', 1, 'active', $2) RETURNING id`,
      [company.id, day],
    );
    actor = {
      id: user.id,
      companyId: company.id,
      companyMembershipId: member.id,
      scope: 'company',
      permissions: [],
    } as AuthenticatedUser;
    employeeId = employee.id;
  });

  afterEach(async () => {
    if (!runner) return;
    await runner.rollbackTransaction();
    await runner.release();
  });

  afterAll(async () => {
    if (AppDataSource.isInitialized) await AppDataSource.destroy();
  });

  it('assigns a default timetable and shift using the workforce assignment schema', async () => {
    const companyId = actor.companyId!;
    await runner.query(
      'UPDATE employees SET company_user_id = $1 WHERE id = $2',
      [actor.companyMembershipId, employeeId],
    );
    const [shift] = await runner.query<{ id: number }[]>(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
       VALUES ($1,'Office hours','IMPORT-OFFICE','FIXED','08:15','17:15','ACTIVE') RETURNING id`,
      [companyId],
    );
    const [timetable] = await runner.query<{ id: number }[]>(
      `INSERT INTO timetables (company_id,name,code,timetable_type,timezone,is_default)
       VALUES ($1,'Office schedule','IMPORT-SCHEDULE','FIXED','Africa/Dar_es_Salaam',true) RETURNING id`,
      [companyId],
    );
    const manager = runner.manager;
    const shiftRepo = manager.getRepository(ShiftAssignment);
    const timetableRepo = manager.getRepository(EmployeeTimetable);
    const employeeRepo = manager.getRepository(Employee);
    const assignmentDomain = new AttendanceAssignmentDomainService(
      shiftRepo,
      timetableRepo,
    );
    const shiftAssignments = new ShiftAssignmentsService(
      shiftRepo,
      manager.getRepository(Shift),
      employeeRepo,
      manager.getRepository(ShiftRotationGroup),
      assignmentDomain,
    );
    const employeeTimetables = new EmployeeTimetablesService(
      timetableRepo,
      manager.getRepository(Timetable),
      employeeRepo,
      assignmentDomain,
    );

    const assignment = { employee_id: employeeId, effective_from: day };
    await employeeTimetables.create(
      companyId,
      {
        ...assignment,
        timetable_id: timetable.id,
        effective_from: '2026-01-01',
        status: EmployeeTimetableStatusEnum.INACTIVE,
      },
      manager,
    );
    const active = await employeeTimetables.create(
      companyId,
      { ...assignment, timetable_id: timetable.id },
      manager,
    );
    const shiftAssignment = await shiftAssignments.create(
      companyId,
      { ...assignment, shift_id: shift.id },
      manager,
    );

    const filter = { employee_id: employeeId };
    const scope = [employeeId];
    expect(
      (await employeeTimetables.findAll(companyId, filter, scope)).data,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: active.id, employeeId }),
      ]),
    );
    expect(
      (await shiftAssignments.findAll(companyId, filter, scope)).data,
    ).toEqual([
      expect.objectContaining({ id: shiftAssignment.id, employeeId }),
    ]);
    await expect(
      employeeTimetables.create(
        companyId,
        {
          ...assignment,
          timetable_id: timetable.id,
          effective_from: '2026-01-06',
        },
        manager,
      ),
    ).rejects.toThrow('overlaps an existing timetable assignment');
  });

  it('uses one assignment store for onboarding retries and admin changes', async () => {
    const [shift] = await runner.query(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
       VALUES ($1,'Office hours','ONB-OFFICE','FIXED','08:15','17:15','ACTIVE') RETURNING id`,
      [actor.companyId],
    );
    const dto = {
      scope_type: 'EMPLOYEE' as const,
      scope_id: employeeId,
      shift_id: shift.id,
      effective_from: day,
      reason: 'Provisioned during onboarding',
    };
    const created = await writeWorkforceAssignment(
      runner.manager,
      actor.companyId!,
      actor.companyMembershipId!,
      dto,
      'onboarding',
    );
    expect(created).toMatchObject({
      origin: 'SHIFT_ASSIGNMENT',
      scope_id: employeeId,
    });
    expect(
      await writeWorkforceAssignment(
        runner.manager,
        actor.companyId!,
        actor.companyMembershipId!,
        dto,
        'onboarding',
      ),
    ).toBeNull();
    expect(
      await runner.manager
        .getRepository(ShiftAssignment)
        .findBy({ employeeId }),
    ).toEqual([expect.objectContaining({ id: created.id, shiftId: shift.id })]);
    expect(
      await overrides.listForRange(actor.companyId!, employeeId, day, day),
    ).toEqual([]);

    const scheduler = {
      ...actor,
      permissions: ['shift_assignments:read', 'shift_assignments:update'],
    };
    expect(await assignments.list(scheduler)).toEqual([
      expect.objectContaining({ id: created.id, origin: created.origin }),
    ]);
    const end = {
      action: 'END' as const,
      effective_to: day,
      reason: 'Confirmed revised coverage',
    };
    await expect(
      assignments.reconcile(
        actor,
        WorkforceAssignmentOrigin.SHIFT_ASSIGNMENT,
        created.id,
        end,
      ),
    ).rejects.toThrow('permission');
    const locked = await periods.create(actor, '2026-01-06', '2026-01-06');
    await runner.query(
      "UPDATE attendance_periods SET status='LOCKED' WHERE id=$1",
      [locked.id],
    );
    await expect(
      assignments.reconcile(
        scheduler,
        WorkforceAssignmentOrigin.SHIFT_ASSIGNMENT,
        created.id,
        end,
      ),
    ).rejects.toThrow('locked attendance period');
    await runner.query(
      "UPDATE attendance_periods SET status='OPEN' WHERE id=$1",
      [locked.id],
    );
    await assignments.reconcile(
      scheduler,
      WorkforceAssignmentOrigin.SHIFT_ASSIGNMENT,
      created.id,
      end,
    );
    expect(
      (await assignments.resolve(actor.companyId!, employeeId, '2026-01-06'))
        .schedule,
    ).toBeUndefined();
    expect(
      await runner.manager
        .getRepository(AttendanceScheduleAuditLog)
        .findBy({ companyId: actor.companyId! }),
    ).toEqual([
      expect.objectContaining({
        entityId: created.id,
        action: 'END',
        afterState: expect.objectContaining({
          reconciliation_reason: 'Confirmed revised coverage',
        }),
      }),
    ]);

    const saved = await runner.manager.getRepository(ShiftAssignment).save({
      companyId: actor.companyId!,
      employeeId,
      shiftId: shift.id,
      effectiveFrom: '2026-01-06',
    });
    expect(
      (await assignments.resolve(actor.companyId!, employeeId, '2026-01-06'))
        .schedule?.id,
    ).toBe(saved.id);
    await expect(
      runner.manager.transaction((manager) =>
        manager.getRepository(ShiftAssignment).save({
          companyId: actor.companyId!,
          employeeId,
          shiftId: shift.id,
          effectiveFrom: '2026-01-07',
        }),
      ),
    ).rejects.toMatchObject({
      driverError: {
        code: '23P01',
        constraint: 'workforce_assignment_dates_exclusive',
      },
    });
  });

  it('recognizes an existing onboarding override and surfaces conflicting provisioning dates', async () => {
    const [first, second] = await runner.query(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
       VALUES ($1,'Office','ONB-OLD','FIXED','08:15','17:15','ACTIVE'),
              ($1,'Evening','ONB-NEW','FIXED','12:00','20:00','ACTIVE') RETURNING id`,
      [actor.companyId],
    );
    await runner.query(
      `INSERT INTO workforce_schedule_entries (entry_kind,company_id,employee_id,shift_id,schedule_date,effective_from,remarks)
       VALUES ('SHIFT_SCHEDULE',$1,$2,$3,$4,$4,'Provisioned from onboarding workflow as centralized shift override')`,
      [actor.companyId, employeeId, first.id, day],
    );
    const dto = {
      scope_type: 'EMPLOYEE' as const,
      scope_id: employeeId,
      shift_id: first.id,
      effective_from: day,
      reason: 'Provisioned during onboarding',
    };
    expect(
      await writeWorkforceAssignment(
        runner.manager,
        actor.companyId!,
        actor.companyMembershipId!,
        dto,
        'onboarding',
      ),
    ).toBeNull();
    await expect(
      writeWorkforceAssignment(
        runner.manager,
        actor.companyId!,
        actor.companyMembershipId!,
        { ...dto, shift_id: second.id },
        'onboarding',
      ),
    ).rejects.toThrow(
      'A previous onboarding shift override already covers these dates',
    );
    expect(
      (await overrides.listForRange(actor.companyId!, employeeId, day, day))[0]
        .shift_id,
    ).toBe(first.id);
  });

  it('keeps previous shift hours while publishing a new revision from ordinary configuration writes', async () => {
    const [{ today }] = await runner.query(
      'SELECT CURRENT_DATE::text AS today',
    );
    const [shift] = await runner.query(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
       VALUES ($1,'Versioned shift','VERSIONED','FIXED','08:15','17:15','ACTIVE') RETURNING id`,
      [actor.companyId],
    );
    await runner.query(
      "SELECT capture_workforce_configuration('SHIFT', $1, NULL, true)",
      [shift.id],
    );
    await runner.query(
      `UPDATE shifts SET start_time = '07:00', end_time = '16:00',
         working_intervals = '[{"startMinute":420,"endMinute":660},{"startMinute":780,"endMinute":960}]'
       WHERE id = $1`,
      [shift.id],
    );
    const before = await versions.find(
      actor.companyId!,
      'SHIFT',
      shift.id,
      day,
    );
    const current = await versions.find(
      actor.companyId!,
      'SHIFT',
      shift.id,
      today,
    );
    expect(before?.configuration?.master.start_time).toBe('08:15:00');
    expect(current?.configuration?.master).toMatchObject({
      start_time: '07:00:00',
      working_intervals: [
        { startMinute: 420, endMinute: 660 },
        { startMinute: 780, endMinute: 960 },
      ],
    });
    expect(current?.id).not.toBe(before?.id);
    await expect(
      runner.manager.transaction((manager) =>
        manager.query(
          `UPDATE shifts SET working_intervals = '[{"startMinute":420,"endMinute":660},{"startMinute":610,"endMinute":960}]' WHERE id = $1`,
          [shift.id],
        ),
      ),
    ).rejects.toThrow('valid_shift_working_interval_configuration');
  });

  it('schedules a future configuration without changing its historical resolution', async () => {
    const [{ today, tomorrow }] = await runner.query(
      `SELECT workforce_company_today($1)::text AS today,(workforce_company_today($1)+1)::text AS tomorrow`,
      [actor.companyId],
    );
    const [live, draft] = await runner.query(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
       VALUES ($1,'Live hours','LIVE-SHIFT','FIXED','08:00','17:00','ACTIVE'),
              ($1,'Prepared hours','FUTURE-SHIFT','FIXED','10:00','19:00','INACTIVE') RETURNING id`,
      [actor.companyId],
    );
    await versions.scheduleRevision(
      actor.companyId!,
      actor.id,
      'SHIFT',
      live.id,
      draft.id,
      tomorrow,
    );
    const current = await versions.find(
      actor.companyId!,
      'SHIFT',
      live.id,
      today,
    );
    const future = await versions.find(
      actor.companyId!,
      'SHIFT',
      live.id,
      tomorrow,
    );
    expect(current?.configuration?.master.start_time).toBe('08:00:00');
    expect(future?.configuration?.master).toMatchObject({
      id: live.id,
      name: 'Live hours',
      start_time: '10:00:00',
      status: 'ACTIVE',
    });
    await expect(
      versions.scheduleRevision(
        actor.companyId!,
        actor.id,
        'SHIFT',
        live.id,
        draft.id,
        today,
      ),
    ).rejects.toThrow('after today');
  });

  it('lists company working time rules in effective date and revision order', async () => {
    const request = { user: actor } as Parameters<
      WorkforceWorkingTimeController['rules']
    >[0];
    await expect(workingTime.rules(request)).resolves.toEqual([]);
    const [otherCompany] = await runner.query(
      `INSERT INTO companies (name, slug) VALUES ('Other Attendance Test', 'other-attendance-close-test') RETURNING id`,
    );
    await runner.query(
      `INSERT INTO workforce_working_time_rules (company_id, effective_on, max_daily_minutes, recorded_by)
       VALUES ($1, '2026-01-10', 480, $3), ($1, '2026-01-01', 360, $3),
              ($1, '2026-01-10', 420, $3), ($2, '2026-01-15', 600, $3)`,
      [actor.companyId, otherCompany.id, actor.id],
    );

    const rules = await workingTime.rules(request);
    expect(
      rules.map(({ effective_on, max_daily_minutes }) => [
        effective_on,
        max_daily_minutes,
      ]),
    ).toEqual([
      ['2026-01-10', 420],
      ['2026-01-10', 480],
      ['2026-01-01', 360],
    ]);
  });

  it('evaluates working time from stored plan intervals and separately assigned availability', async () => {
    await runner.query(
      `INSERT INTO workforce_working_time_rules (company_id,effective_on,max_daily_minutes,max_weekly_minutes,
          min_shift_rest_minutes,min_weekly_rest_minutes,max_consecutive_days,max_daily_availability_minutes,
          on_call_counts_as_work,block_period,recorded_by)
       VALUES ($1,$2,350,1000,90,1800,2,90,true,true,$3)`,
      [actor.companyId, day, actor.id],
    );
    for (const date of [day, '2026-01-06', '2026-01-07']) {
      const span = (from: string, through: string) => ({
        startsAt: `${date}T${from}:00Z`,
        endsAt: `${date}T${through}:00Z`,
      });
      const planned = {
        timezone: 'UTC',
        attendanceObligation: {
          workingMinutes: 240,
          intervals: [span('08:00', '10:00'), span('11:00', '13:00')],
        },
        shiftSessions: [span('08:00', '10:00'), span('11:00', '13:00')],
        availability: [
          { ...span('09:00', '12:00'), kind: 'ON_CALL' },
          { ...span('15:00', '17:00'), kind: 'STANDBY' },
        ],
      };
      await runner.query(
        `INSERT INTO workforce_daily_plans (company_id,employee_id,attendance_date,schedule_snapshot) VALUES ($1,$2,$3,$4)`,
        [actor.companyId, employeeId, date, planned],
      );
    }
    const issues = await runner.query(
      `SELECT * FROM workforce_working_time_issues($1,$2::date,$3::date) ORDER BY attendance_date,reason`,
      [actor.companyId, day, '2026-01-07'],
    );
    expect(
      issues.filter((item) => item.reason === 'DAILY_AVAILABILITY_MINUTES'),
    ).toHaveLength(3);
    expect(
      issues.find((item) => item.reason === 'SHIFT_REST_MINUTES'),
    ).toMatchObject({
      measured_minutes: 0,
      limit_minutes: 90,
      block_period: true,
    });
    expect(
      issues.find((item) => item.reason === 'CONSECUTIVE_WORK_DAYS'),
    ).toMatchObject({ measured_minutes: 3, limit_minutes: 2 });
    expect(
      issues.some((item) =>
        ['DAILY_WORK_MINUTES', 'WEEKLY_REST_MINUTES'].includes(item.reason),
      ),
    ).toBe(false);
    await runner.query(
      `UPDATE workforce_daily_plans SET stale=true WHERE company_id=$1 AND attendance_date=$2`,
      [actor.companyId, day],
    );
    const remaining = await runner.query(
      `SELECT * FROM workforce_working_time_issues($1,$2::date,$3::date)`,
      [actor.companyId, day, '2026-01-07'],
    );
    expect(
      remaining.some((item) => item.reason === 'CONSECUTIVE_WORK_DAYS'),
    ).toBe(false);
  });

  it('records a scoped availability assignment, rejects overlaps, and preserves its cancellation', async () => {
    const [{ date }] = await runner.query(
      `SELECT (workforce_company_today($1)+2)::text AS date`,
      [actor.companyId],
    );
    const request = { user: actor } as Parameters<
      WorkforceWorkingTimeController['assign']
    >[0];
    const value = {
      employee_id: employeeId,
      date,
      kind: 'ON_CALL' as const,
      starts_at: `${date}T17:00:00Z`,
      ends_at: `${date}T21:00:00Z`,
      reason: 'Coverage',
    };
    const result = await workingTime.assign(request, value);
    await expect(
      workingTime.assign(request, { ...value, kind: 'STANDBY' }),
    ).rejects.toThrow('duplicates or overlaps');
    rotationAccess.getAccessibleEmployeeIds.mockResolvedValueOnce([]);
    await expect(
      workingTime.list(request, employeeId, date, date),
    ).rejects.toThrow('Employee not found');
    expect(
      await workingTime.list(request, employeeId, date, date),
    ).toMatchObject([{ id: result.id, kind: 'ON_CALL' }]);
    await workingTime.remove(request, employeeId, result.id);
    expect(await workingTime.list(request, employeeId, date, date)).toEqual([]);
    const [cancelled] = await runner.query(
      'SELECT cancelled_by,cancelled_at FROM workforce_day_assignments WHERE id=$1',
      [result.id],
    );
    expect(cancelled).toMatchObject({
      cancelled_by: actor.id,
      cancelled_at: expect.any(Date),
    });
    expect((await workingTime.assign(request, value)).id).not.toBe(result.id);
  });

  it('resolves published roster entries from the shared override store and rejects manual overlaps', async () => {
    const [roster] = await runner.query(
      `INSERT INTO workforce_schedule_entries (entry_kind,company_id,employee_id,schedule_date,is_off_day,status,source)
       VALUES ('PUBLISHED_EMPLOYEE_SCHEDULE',$1,$2,$3,true,'PUBLISHED','SATURDAY_ROTATION') RETURNING id`,
      [actor.companyId, employeeId, day],
    );
    expect(
      await overrides.listForRange(actor.companyId!, employeeId, day, day),
    ).toMatchObject([
      { origin: 'PUBLISHED_EMPLOYEE_SCHEDULE', is_off_day: true },
    ]);
    await expect(
      runner.manager.transaction((manager) =>
        manager.query(
          `INSERT INTO workforce_schedule_entries (entry_kind,company_id,employee_id,schedule_date,effective_from,effective_to,is_off_day)
       VALUES ('SHIFT_SCHEDULE',$1,$2,$3,$3,$3,true)`,
          [actor.companyId, employeeId, day],
        ),
      ),
    ).rejects.toThrow('overlaps an existing published override');
    await runner.query(
      "UPDATE workforce_schedule_entries SET status = 'DRAFT' WHERE id = $1 AND entry_kind='PUBLISHED_EMPLOYEE_SCHEDULE'",
      [roster.id],
    );
    expect(
      await overrides.listForRange(actor.companyId!, employeeId, day, day),
    ).toEqual([]);
    const [archive] = await runner.query(
      "SELECT revoked_at FROM workforce_schedule_overrides WHERE origin_id=$1 AND origin='PUBLISHED_EMPLOYEE_SCHEDULE'",
      [roster.id],
    );
    expect(archive.revoked_at).toBeTruthy();
  });

  it('resolves effective group membership independently of physical access enrollment', async () => {
    const group = await assignments.createGroup(actor, 'Field team');
    await assignments.addMembership(actor, group.id, {
      employee_id: employeeId,
      effective_from: '2026-01-06',
    });
    const [shift] = await runner.query(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
       VALUES ($1,'Field shift','FIELD','FIXED','09:00','17:00','ACTIVE') RETURNING id`,
      [actor.companyId],
    );
    await assignments.create(actor, {
      scope_type: 'GROUP',
      scope_id: group.id,
      effective_from: day,
      shift_id: shift.id,
      reason: 'Field team hours',
    });
    expect(
      (await assignments.resolve(actor.companyId!, employeeId, day)).schedule,
    ).toBeUndefined();
    expect(
      (await assignments.resolve(actor.companyId!, employeeId, '2026-01-06'))
        .schedule?.shift_id,
    ).toBe(shift.id);
  });

  it('queues a single durable summary update on official-duty approval and cancellation', async () => {
    await runner.query(
      `INSERT INTO attendance_daily_summaries (company_id,employee_id,attendance_date,schedule_source,attendance_status)
       VALUES ($1,$2,$3,'SHIFT_ASSIGNMENT','PENDING')`,
      [actor.companyId, employeeId, day],
    );
    const [duty] = await runner.query(
      `INSERT INTO attendance_business_trips (company_id,employee_id,start_date,end_date,status)
       VALUES ($1,$2,$3,$3,'approved') RETURNING id`,
      [actor.companyId, employeeId, day],
    );
    await runner.query(
      "UPDATE attendance_business_trips SET status='cancelled' WHERE id=$1",
      [duty.id],
    );
    const jobs = await runner.query(
      `SELECT date_from::text, date_to::text, metadata->>'refresh_mode' AS mode FROM attendance_recalculation_jobs
       WHERE company_id=$1 AND employee_id=$2 AND reason='WORKFORCE_CHANGE'`,
      [actor.companyId, employeeId],
    );
    expect(jobs).toEqual([
      { date_from: day, date_to: day, mode: 'summaries_only' },
    ]);
  });

  it('queues original schedule dates when a direct assignment is cancelled', async () => {
    const [shift] = await runner.query(
      "INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status) VALUES ($1,'Standard','STD','FIXED','08:00','17:00','ACTIVE') RETURNING id",
      [actor.companyId],
    );
    const [assignment] = await runner.query(
      `INSERT INTO workforce_assignments (origin,company_id,scope_id,shift_id,effective_from,effective_to)
       VALUES ('SHIFT_ASSIGNMENT',$1,$2,$3,$4,$4) RETURNING id`,
      [actor.companyId, employeeId, shift.id, day],
    );
    await runner.query(
      `INSERT INTO attendance_daily_summaries (company_id,employee_id,attendance_date,schedule_source,attendance_status)
       VALUES ($1,$2,$3,'SHIFT_ASSIGNMENT','PENDING')`,
      [actor.companyId, employeeId, day],
    );
    await runner.query(
      "DELETE FROM workforce_assignments WHERE id=$1 AND origin='SHIFT_ASSIGNMENT'",
      [assignment.id],
    );
    expect(
      await runner.query(
        `SELECT date_from::text AS date, metadata->>'source' AS source FROM attendance_recalculation_jobs
       WHERE company_id=$1 AND employee_id=$2 AND reason='WORKFORCE_CHANGE'`,
        [actor.companyId, employeeId],
      ),
    ).toEqual([{ date: day, source: 'shift_assignments' }]);
  });

  it('resolves department movement as of its effective day', async () => {
    const [from, to] = await runner.query(
      "INSERT INTO departments (company_id, name) VALUES ($1,'Initial'), ($1,'Destination') RETURNING id",
      [actor.companyId],
    );
    for (const [department, date] of [
      [from.id, day],
      [to.id, '2026-01-06'],
    ]) {
      await runner.query(
        "SELECT set_config('hrms.workforce_effective_date',$1,true)",
        [date],
      );
      await runner.query(
        'UPDATE employees SET primary_department_id=$1 WHERE id=$2',
        [department, employeeId],
      );
    }
    const result = await runner.query(
      `SELECT days.work_date::text, org.department_id FROM (VALUES ($3::date), ($4::date)) days(work_date)
       CROSS JOIN LATERAL workforce_employee_organization_on($1,$2,days.work_date) org ORDER BY work_date`,
      [actor.companyId, employeeId, day, '2026-01-06'],
    );
    expect(result).toEqual([
      { work_date: day, department_id: from.id },
      { work_date: '2026-01-06', department_id: to.id },
    ]);
  });

  it('validates, approves, locks, preserves the snapshot, and hands off once', async () => {
    const period = await periods.create(actor, day, day);
    await periods.transition(actor, period.id, { action: 'review' });
    await expect(
      periods.transition(actor, period.id, { action: 'approve' }),
    ).rejects.toThrow('closing blockers');
    await runner.query(
      `INSERT INTO attendance_daily_summaries
        (company_id, employee_id, attendance_date, schedule_source, attendance_status, primary_status, punch_status, work_minutes, schedule_snapshot)
        VALUES ($1, $2, $3, 'SHIFT_ASSIGNMENT', 'PRESENT', 'PRESENT', 'COMPLETE', 480,
          '{"scheduled":{"workingMinutes":480},"attendanceObligation":{"workingMinutes":480}}')`,
      [actor.companyId, employeeId, day],
    );
    await periods.transition(actor, period.id, { action: 'approve' });
    await runner.query(
      `UPDATE attendance_daily_summaries SET work_minutes = 450,
       flags = COALESCE(flags,'{}')::jsonb || '{"nightWorkMinutes":120,"qualifyingShiftWork":true}'::jsonb
       WHERE company_id = $1`,
      [actor.companyId],
    );
    await expect(
      periods.transition(actor, period.id, { action: 'lock' }),
    ).rejects.toThrow('changed after approval');
    await periods.transition(actor, period.id, { action: 'review' });
    await periods.transition(actor, period.id, { action: 'approve' });
    expect(
      (await periods.transition(actor, period.id, { action: 'lock' })).status,
    ).toBe('LOCKED');
    expect((await periods.snapshot(actor, period.id, 0, 25)).data).toEqual([
      expect.objectContaining({
        work_minutes: 450,
        schedule_snapshot: {
          scheduled: { workingMinutes: 480 },
          attendanceObligation: { workingMinutes: 480 },
        },
      }),
    ]);
    expect((await periods.report(actor, period.id, 'register')).rows).toEqual([
      ['E0001', 'Test Employee', 'PRESENT'],
    ]);
    await expect(
      runner.manager.transaction((manager) =>
        manager.query(
          'UPDATE attendance_daily_summaries SET work_minutes = 0 WHERE company_id = $1',
          [actor.companyId],
        ),
      ),
    ).rejects.toThrow('Attendance period is locked');

    const [calendar] = await runner.query(
      `INSERT INTO payroll_calendars
      (company_id, code, name, start_date, end_date, payment_day, cutoff_day, version)
      VALUES ($1, 'TEST', 'Test calendar', '2026-01-01', '2026-01-31', 25, 20, 1) RETURNING id`,
      [actor.companyId],
    );
    const [payroll] = await runner.query(
      `INSERT INTO payroll_periods
      (company_id, calendar_id, sequence, code, name, start_date, end_date, cutoff_date, payment_date, status, version)
      VALUES ($1, $2, 1, '2026-01', 'January', '2026-01-01', '2026-01-31', '2026-01-20', '2026-01-25', 'OPEN', 1) RETURNING id`,
      [actor.companyId, calendar.id],
    );
    expect((await periods.handoff(actor, period.id, payroll.id)).inserted).toBe(
      1,
    );
    expect((await periods.handoff(actor, period.id, payroll.id)).inserted).toBe(
      0,
    );
    const [transferred] = await runner.query(
      `SELECT reference_data->'schedule_snapshot'->'scheduled'->>'workingMinutes' AS scheduled_minutes
       FROM attendance_payroll_inputs WHERE attendance_period_id = $1`,
      [period.id],
    );
    expect(transferred).toEqual({ scheduled_minutes: '480' });
    const structure = {
      structure: { code: 'MONTHLY', effectiveFrom: day, effectiveTo: null },
      lines: [
        {
          calculationMethod: 'HOURLY_FORMULA',
          component: {
            id: 1,
            code: 'NIGHT_SHIFT_PREMIUM',
            status: 'ACTIVE',
            category: 'EARNING',
            includeInGross: true,
            calculationConfig: {
              hourly_multiplier: '1',
              monthly_hours_divisor: '160',
            },
          },
        },
        {
          calculationMethod: 'DAILY_RATE',
          amount: '3000',
          component: {
            id: 2,
            code: 'SHIFT_ALLOWANCE',
            status: 'ACTIVE',
            category: 'EARNING',
            includeInGross: true,
          },
        },
      ],
    } as unknown as ResolvedSalaryStructure;
    const readiness = new EnrollmentReadinessService(null!, null!, null!);
    const premiums = await readiness['attendancePremiums'](
      runner.manager,
      { id: payroll.id, startDate: day, endDate: day } as never,
      {
        companyId: actor.companyId,
        employeeId,
        effectiveFrom: day,
        effectiveTo: null,
        salaryStructureCode: 'MONTHLY',
      } as never,
      [
        {
          id: 78,
          effectiveFrom: day,
          effectiveTo: null,
          baseSalary: '1000000',
          salaryStructureCode: 'MONTHLY',
        } as never,
      ],
      structure.lines,
      structure,
      { payableFrom: day, payableTo: day },
    );
    expect(premiums.problems).toEqual([]);
    expect(
      premiums.inputs.map(({ component, amount }) => [component.code, amount]),
    ).toEqual([
      ['NIGHT_SHIFT_PREMIUM', '12500.00'],
      ['SHIFT_ALLOWANCE', '3000.00'],
    ]);
    await expect(
      periods.transition(actor, period.id, {
        action: 'reopen',
        note: 'Review',
      }),
    ).rejects.toThrow('payroll');
    await expect(
      periods.get({ ...actor, companyId: -1 }, period.id),
    ).rejects.toThrow('not found');

    const nextDay = '2026-01-06';
    await runner.query(
      `INSERT INTO attendance_daily_summaries
      (company_id, employee_id, attendance_date, schedule_source, attendance_status, primary_status, punch_status, work_minutes)
      VALUES ($1, $2, $3, 'SHIFT_ASSIGNMENT', 'PRESENT', 'PRESENT', 'COMPLETE', 480)`,
      [actor.companyId, employeeId, nextDay],
    );
    const multiDay = await periods.create(actor, day, nextDay);
    await periods.transition(actor, multiDay.id, { action: 'review' });
    await periods.transition(actor, multiDay.id, { action: 'approve' });
    expect(
      (await periods.transition(actor, multiDay.id, { action: 'lock' })).status,
    ).toBe('LOCKED');
    await expect(
      periods.handoff(actor, multiDay.id, payroll.id),
    ).rejects.toThrow('another attendance period');
    await periods.transition(actor, multiDay.id, {
      action: 'reopen',
      note: 'Recheck the second day',
    });
    const [daily] = await runner.query(
      `SELECT finalized_at FROM attendance_daily_summaries WHERE company_id = $1 AND attendance_date = $2`,
      [actor.companyId, day],
    );
    expect(daily.finalized_at).toBeTruthy();
  });

  it('blocks review confirmation for an absence whose punches are still in progress', async () => {
    const period = await periods.create(actor, day, day);
    await periods.transition(actor, period.id, { action: 'review' });
    const [summary] = await runner.query(
      `INSERT INTO attendance_daily_summaries
        (company_id, employee_id, attendance_date, schedule_source, attendance_status, primary_status, punch_status)
        VALUES ($1, $2, $3, 'SHIFT_ASSIGNMENT', 'ABSENT', 'ABSENT', 'IN_PROGRESS') RETURNING id`,
      [actor.companyId, employeeId, day],
    );
    await expect(
      periods.confirmAbsence(actor, period.id, summary.id, 'Checked punches'),
    ).rejects.toThrow('eligible for review');
    expect((await periods.get(actor, period.id)).blockers).toContainEqual({
      reason: 'INCOMPLETE_PUNCHES',
      count: 1,
    });
  });

  it('previews and imports punches once, preserving the input and queuing a rebuild', async () => {
    const file = {
      originalname: 'attendance.csv',
      buffer: Buffer.from(
        `employee_no,attendance_date,event_time,direction\nE0001,${day},${day}T08:15:00+03:00,IN\n`,
      ),
    };
    const preview = await imports.preview(actor, file);
    expect(preview).toMatchObject({ valid_rows: 1, errors: [] });
    expect(await imports.import(actor, file, preview.sha256)).toMatchObject({
      imported: 1,
      duplicates: 0,
    });
    expect(await imports.import(actor, file, preview.sha256)).toMatchObject({
      imported: 0,
      duplicates: 1,
    });
    const [event] = await runner.query(
      `SELECT source, raw_payload_snapshot FROM attendance_processed_events WHERE company_id = $1`,
      [actor.companyId],
    );
    expect(event).toMatchObject({
      source: 'MANUAL',
      raw_payload_snapshot: { employeeNo: 'E0001' },
    });
    const [job] = await runner.query(
      `SELECT employee_id, status FROM attendance_recalculation_jobs WHERE company_id = $1`,
      [actor.companyId],
    );
    expect(job).toMatchObject({ employee_id: employeeId, status: 'PENDING' });
  });

  it('uses the individual scope before the company default and prevents overlapping assignments', async () => {
    const [companyShift, employeeShift] = await runner.query(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
      VALUES ($1,'Office shift','OFFICE','FIXED','08:15','17:15','ACTIVE'),
             ($1,'Evening shift','EVENING','FIXED','12:00','20:00','ACTIVE') RETURNING id`,
      [actor.companyId],
    );
    await assignments.create(actor, {
      scope_type: 'COMPANY',
      effective_from: day,
      shift_id: companyShift.id,
      reason: 'Default hours',
    });
    const individual = {
      scope_type: 'EMPLOYEE' as const,
      scope_id: employeeId,
      effective_from: '2026-01-06',
      shift_id: employeeShift.id,
      reason: 'Temporary hours',
    };
    await assignments.create(actor, individual);
    expect(
      (await assignments.resolve(actor.companyId!, employeeId, day)).schedule
        ?.shift_id,
    ).toBe(companyShift.id);
    expect(
      (await assignments.resolve(actor.companyId!, employeeId, '2026-01-07'))
        .schedule?.shift_id,
    ).toBe(employeeShift.id);
    await expect(assignments.create(actor, individual)).rejects.toThrow(
      'already covers',
    );
    await expect(
      runner.manager.transaction((manager) =>
        manager.query(
          `INSERT INTO workforce_assignments (company_id, scope_type, scope_id, effective_from, shift_id, reason, assigned_by)
       VALUES ($1, 'EMPLOYEE', $2, '2026-01-07', $3, 'Overlapping write', $4)`,
          [
            actor.companyId,
            employeeId,
            employeeShift.id,
            actor.companyMembershipId,
          ],
        ),
      ),
    ).rejects.toThrow('assignment_schedule_dates_exclusive');
    expect(await assignments.options(actor)).toMatchObject({
      shifts: expect.arrayContaining([
        expect.objectContaining({ id: employeeShift.id }),
      ]),
    });
  });

  it('rejects a direct assignment write referencing another company’s shift', async () => {
    const [foreignCompany] = await runner.query(
      `INSERT INTO companies (name, slug) VALUES ('Another company', 'attendance-foreign') RETURNING id`,
    );
    const [shift] = await runner.query(
      `INSERT INTO shifts (company_id, name, code, shift_type, start_time, end_time, status)
       VALUES ($1, 'Foreign shift', 'FOREIGN', 'FIXED', '09:00', '17:00', 'ACTIVE') RETURNING id`,
      [foreignCompany.id],
    );
    await expect(
      runner.manager.transaction((manager) =>
        manager.query(
          `INSERT INTO workforce_assignments (company_id, scope_type, scope_id, effective_from, shift_id, reason, assigned_by)
       VALUES ($1, 'COMPANY', 0, $2, $3, 'Foreign shift', $4)`,
          [actor.companyId, day, shift.id, actor.companyMembershipId],
        ),
      ),
    ).rejects.toThrow('workforce_assignments_company_id_shift_id_fkey');
  });

  it('publishes a staffed Saturday rotation and applies an approved employee swap', async () => {
    const [department] = await runner.query(
      `INSERT INTO departments (company_id, name) VALUES ($1,'Operations') RETURNING id`,
      [actor.companyId],
    );
    await runner.query(
      `UPDATE employees SET primary_department_id = $1 WHERE id = $2`,
      [department.id, employeeId],
    );
    const [second] = await runner.query(
      `INSERT INTO employees
      (company_id, primary_department_id, employee_no, first_name, last_name, gender, version, employment_status, hire_date)
      VALUES ($1, $2, 'E0002', 'Second', 'Employee', 'male', 1, 'active', $3) RETURNING id`,
      [actor.companyId, department.id, day],
    );
    const now = new Date();
    const month = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    )
      .toISOString()
      .slice(0, 7);
    const criteria = { department_id: department.id, month, minimum_staff: 1 };
    rotationAccess.getAccessibleDepartmentIds.mockResolvedValue([
      department.id,
    ]);
    rotationAccess.getAccessibleEmployeeIds.mockResolvedValue([employeeId]);
    await expect(rotations.preview(actor, criteria)).rejects.toThrow(
      'outside your scheduling access',
    );
    rotationAccess.getAccessibleEmployeeIds.mockResolvedValue([
      employeeId,
      second.id,
    ]);
    await expect(
      rotations.preview(actor, { ...criteria, scope_type: 'COMPANY' }),
    ).rejects.toThrow('rotation scope');
    const preview = await rotations.preview(actor, criteria);
    expect(preview.unassigned).toEqual([]);
    const proposal = await rotations.propose(actor, {
      ...criteria,
      assignments: preview.assignments,
    });
    await expect(rotations.publish(actor, proposal.id)).rejects.toThrow(
      'before publishing',
    );
    await expect(
      rotations.decideProposal(actor, proposal.id, { status: 'APPROVED' }),
    ).rejects.toThrow('different user');
    const [reviewerUser] = await runner.query(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password)
       VALUES ('AT-APPROVER','Rotation','Approver','+255700111223','rotation-approver@example.test','test-fixture') RETURNING id`,
    );
    const [reviewerMembership] = await runner.query(
      'INSERT INTO company_users (company_id,user_id) VALUES ($1,$2) RETURNING id',
      [actor.companyId, reviewerUser.id],
    );
    const reviewer = {
      ...actor,
      id: reviewerUser.id,
      companyMembershipId: reviewerMembership.id,
    };
    await rotations.decideProposal(reviewer, proposal.id, {
      status: 'APPROVED',
    });
    const rotation = await rotations.publish(actor, proposal.id);
    expect(await rotations.list(actor)).toEqual([
      expect.objectContaining({ id: rotation.id }),
    ]);
    rotationAccess.getAccessibleEmployeeIds.mockResolvedValue([employeeId]);
    expect(await rotations.list(actor)).toEqual([]);
    rotationAccess.getAccessibleEmployeeIds.mockResolvedValue(null);
    const assigned = rotation.assignments.find(
      (row) => row.employee_id === employeeId,
    )!;
    const replacement = preview.staff.find(
      (item) => !rotation.assignments.some((row) => row.date === item.date),
    )!.date;
    const request = await rotations.request(
      { ...actor, employeeId },
      {
        request_type: 'SATURDAY_SWAP',
        schedule_date: assigned.date,
        replacement_date: replacement,
        reason: 'Family commitment',
      },
    );
    await expect(
      rotations.review({ ...actor, employeeId }, request.id, {
        status: 'APPROVED',
      }),
    ).rejects.toThrow('your own');
    expect(
      await rotations.review(actor, request.id, { status: 'APPROVED' }),
    ).toMatchObject({ status: 'APPROVED' });
    const [row] = await runner.query(
      `SELECT schedule_date::text AS schedule_date, is_off_day FROM workforce_schedule_entries
       WHERE employee_id=$1 AND entry_kind='PUBLISHED_EMPLOYEE_SCHEDULE'`,
      [employeeId],
    );
    expect(row).toEqual({ schedule_date: replacement, is_off_day: true });
  });
});
