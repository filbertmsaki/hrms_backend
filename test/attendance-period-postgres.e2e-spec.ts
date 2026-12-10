import { DataSource, QueryRunner } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { AttendancePeriodsService } from '../src/modules/hr/attendance/processing/attendance-periods.service';
import { AttendancePunchImportService } from '../src/modules/hr/attendance/processing/attendance-punch-import.service';
import { AttendanceScheduleResolverService } from '../src/modules/hr/attendance/processing/attendance-schedule-resolver.service';
import { AttendanceScopeAssignmentsService } from '../src/modules/hr/attendance/processing/attendance-scope-assignments.service';
import { AttendanceRotationService } from '../src/modules/hr/attendance/schedules/attendance-rotation.service';
import { AttendanceScheduleAuditService } from '../src/modules/hr/attendance/schedules/attendance-schedule-audit.service';
import { AttendanceScheduleAuditLog } from '../src/modules/hr/attendance/schedules/entities/attendance-schedule-audit-log.entity';
import { HrAccessService } from '../src/modules/hr/shared/hr-access.service';

describe('Attendance closing and import against PostgreSQL', () => {
  let runner: QueryRunner;
  let periods: AttendancePeriodsService;
  let imports: AttendancePunchImportService;
  let assignments: AttendanceScopeAssignmentsService;
  let rotations: AttendanceRotationService;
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
    const access = {
      getAccessibleEmployeeIds: jest.fn().mockResolvedValue(null),
    } as unknown as HrAccessService;
    periods = new AttendancePeriodsService(customDataSource, access);
    imports = new AttendancePunchImportService(customDataSource, access);
    assignments = new AttendanceScopeAssignmentsService(
      customDataSource,
      access,
    );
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

  it('validates, approves, locks, preserves the snapshot, and hands off once', async () => {
    const period = await periods.create(actor, day, day);
    await periods.transition(actor, period.id, { action: 'review' });
    await expect(
      periods.transition(actor, period.id, { action: 'approve' }),
    ).rejects.toThrow('closing blockers');
    await runner.query(
      `INSERT INTO attendance_daily_summaries
        (company_id, employee_id, attendance_date, schedule_source, attendance_status, primary_status, punch_status, work_minutes)
        VALUES ($1, $2, $3, 'SHIFT_ASSIGNMENT', 'PRESENT', 'PRESENT', 'COMPLETE', 480)`,
      [actor.companyId, employeeId, day],
    );
    await periods.transition(actor, period.id, { action: 'approve' });
    await runner.query(
      'UPDATE attendance_daily_summaries SET work_minutes = 450 WHERE company_id = $1',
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
      expect.objectContaining({ work_minutes: 450 }),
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
    expect(await assignments.options(actor)).toMatchObject({
      shifts: expect.arrayContaining([
        expect.objectContaining({ id: employeeShift.id }),
      ]),
    });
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
    await runner.query(
      `INSERT INTO employees
      (company_id, primary_department_id, employee_no, first_name, last_name, gender, version, employment_status, hire_date)
      VALUES ($1, $2, 'E0002', 'Second', 'Employee', 'male', 1, 'active', $3)`,
      [actor.companyId, department.id, day],
    );
    const now = new Date();
    const month = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    )
      .toISOString()
      .slice(0, 7);
    const criteria = { department_id: department.id, month, minimum_staff: 1 };
    const preview = await rotations.preview(actor, criteria);
    expect(preview.unassigned).toEqual([]);
    const rotation = await rotations.publish(actor, {
      ...criteria,
      assignments: preview.assignments,
    });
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
      `SELECT schedule_date::text AS schedule_date, is_off_day FROM employee_work_schedules WHERE employee_id = $1`,
      [employeeId],
    );
    expect(row).toEqual({ schedule_date: replacement, is_off_day: true });
  });
});
