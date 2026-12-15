import { DataSource } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import { EmployeeWorkSchedule } from '../src/modules/hr/attendance/schedules/entities/employee-work-schedule.entity';
import { ShiftAssignment } from '../src/modules/hr/attendance/shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftSchedule } from '../src/modules/hr/attendance/shift/shift-schedules/entities/shift-schedule.entity';
import { EmployeeTimetable } from '../src/modules/hr/attendance/timetable/employee-timetables/entities/employee-timetable.entity';
import { retireWorkforceLegacyStorage } from '../src/scripts/retire-workforce-legacy-storage';

describe('Canonical workforce storage retirement (PostgreSQL)', () => {
  let source: DataSource;

  beforeAll(async () => {
    const databaseName = process.env.DB_NAME;
    const usesIsolatedCiDatabase =
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.NODE_ENV === 'test' &&
      process.env.DB_HOST === '127.0.0.1' &&
      databaseName === 'hrms_e2e';
    if (!databaseName?.endsWith('_test_db') && !usesIsolatedCiDatabase) {
      throw new Error('Use a disposable PostgreSQL test database.');
    }
    source = await new DataSource({
      ...AppDataSource.options,
      migrations: [],
    }).initialize();
  });

  afterAll(async () => {
    if (source?.isInitialized) await source.destroy();
  });

  it('rechecks conflicts and keeps repository operations scoped after removing the views', async () => {
    const runner = source.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    const db = runner.manager;
    try {
      const [company] = await db.query(
        `INSERT INTO companies (slug,name) VALUES ('canonical-retirement-fixture','Canonical retirement fixture') RETURNING id`,
      );
      const [employee] = await db.query(
        `INSERT INTO employees (company_id,employee_no,first_name,last_name,gender,employment_status,version)
        VALUES ($1,'RET-1','Retirement','Fixture','male','active',1) RETURNING id`,
        [company.id],
      );
      const [shift] = await db.query(
        `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,status)
        VALUES ($1,'Retirement shift','RETIRE-FIXED','FIXED','08:00','17:00','ACTIVE') RETURNING id`,
        [company.id],
      );
      const [timetable] = await db.query(
        `INSERT INTO timetables (company_id,name,code,status,timetable_type,timezone)
        VALUES ($1,'Retirement work schedule','RETIRE-WEEK','ACTIVE','FIXED','UTC') RETURNING id`,
        [company.id],
      );
      const [{ date }] = await db.query(
        'SELECT (workforce_company_today($1)+1)::text AS date',
        [company.id],
      );
      const common = { companyId: company.id, employeeId: employee.id };
      const manual = db.getRepository(ShiftSchedule);
      const roster = db.getRepository(EmployeeWorkSchedule);
      const direct = db.getRepository(ShiftAssignment);
      const workSchedule = db.getRepository(EmployeeTimetable);
      const first = await manual.save(
        manual.create({
          ...common,
          shiftId: shift.id,
          scheduleDate: date,
          effectiveFrom: date,
          effectiveTo: date,
        }),
      );
      const firstId = first.id;
      // Model overlapping evidence from the earlier migration, before the
      // canonical trigger stopped accepting new overlapping publications.
      await db.query(
        'ALTER TABLE workforce_schedule_entries DISABLE TRIGGER persist_workforce_override',
      );
      await db.query(
        `INSERT INTO workforce_schedule_entries (entry_kind,id,company_id,employee_id,schedule_date,shift_id,status)
        VALUES ('PUBLISHED_EMPLOYEE_SCHEDULE',$1,$2,$3,$4,$5,'PUBLISHED')`,
        [first.id, company.id, employee.id, date, shift.id],
      );
      await db.query(
        'ALTER TABLE workforce_schedule_entries ENABLE TRIGGER persist_workforce_override',
      );
      await db.query(
        `INSERT INTO workforce_schedule_overrides (company_id,employee_id,origin,origin_id,override_type,precedence,
        schedule_date,effective_from,effective_to,shift_id,is_off_day)
        VALUES ($1,$2,'PUBLISHED_EMPLOYEE_SCHEDULE',$3,'MANUAL',20,$4,$4,$4,$5,false)`,
        [company.id, employee.id, first.id, date, shift.id],
      );
      const report = await retireWorkforceLegacyStorage(db, false);
      expect(report.conflicts).toContainEqual({
        company_id: company.id,
        kind: 'override',
        active: true,
        count: 1,
      });
      await expect(retireWorkforceLegacyStorage(db, true)).rejects.toThrow(
        'Retirement blocked',
      );

      // Withdraw the generated row while retaining its recorded override history.
      await roster.update(
        { id: first.id, companyId: company.id },
        { status: 'DRAFT' },
      );
      expect(
        await manual.findOneBy({ id: first.id, companyId: company.id }),
      ).toMatchObject({ effectiveFrom: date });

      const assignment = await direct.save(
        direct.create({ ...common, shiftId: shift.id, effectiveFrom: date }),
      );
      const assignmentId = assignment.id;
      await db.query(
        `INSERT INTO workforce_assignments (origin,id,company_id,scope_id,timetable_id,effective_from)
        VALUES ('EMPLOYEE_TIMETABLE',$1,$2,$3,$4,$5)`,
        [assignment.id, company.id, employee.id, timetable.id, date],
      );
      expect((await retireWorkforceLegacyStorage(db, true)).retired).toBe(true);
      expect((await retireWorkforceLegacyStorage(db, false)).objects).toEqual(
        [],
      );

      await direct.update(assignment.id, { effectiveTo: date });
      expect(
        (await workSchedule.findOneByOrFail({ id: assignment.id })).effectiveTo,
      ).toBeNull();
      await direct.remove(assignment);
      expect(await workSchedule.findOneBy({ id: assignmentId })).toMatchObject({
        timetableId: timetable.id,
      });
      await manual.remove(first);
      expect(await roster.findOneBy({ id: firstId })).toMatchObject({
        status: 'DRAFT',
        source: 'MANUAL',
      });
      const replacement = await manual.save(
        manual.create({
          ...common,
          shiftId: shift.id,
          scheduleDate: date,
          effectiveFrom: date,
          effectiveTo: date,
        }),
      );
      expect(replacement.id).toBeGreaterThan(firstId);
      const [snapshot] = await db.query(
        `SELECT origin FROM workforce_schedule_overrides
        WHERE company_id=$1 AND origin_id=$2 AND revoked_at IS NULL`,
        [company.id, replacement.id],
      );
      expect(snapshot.origin).toBe('SHIFT_SCHEDULE');
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });
});
