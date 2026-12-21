import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnableDirectWorkforceStorageWrites1799000042000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      LOCK TABLE workforce_assignments, workforce_schedule_entries IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE workforce_assignments ALTER COLUMN id DROP DEFAULT, ALTER COLUMN working_days DROP DEFAULT;
      ALTER TABLE workforce_schedule_entries ALTER COLUMN id DROP DEFAULT;

      SELECT setval('workforce_scoped_assignment_id_seq', GREATEST(COALESCE(max(id),1),s.last_value),
        count(a.id)>0 OR s.is_called) FROM workforce_scoped_assignment_id_seq s
        LEFT JOIN workforce_assignments a ON a.origin='SCOPED' GROUP BY s.last_value,s.is_called;
      SELECT setval('shift_assignments_id_seq', GREATEST(COALESCE(max(id),1),s.last_value),
        count(a.id)>0 OR s.is_called) FROM shift_assignments_id_seq s
        LEFT JOIN workforce_assignments a ON a.origin='SHIFT_ASSIGNMENT' GROUP BY s.last_value,s.is_called;
      SELECT setval('employee_timetables_id_seq', GREATEST(COALESCE(max(id),1),s.last_value),
        count(a.id)>0 OR s.is_called) FROM employee_timetables_id_seq s
        LEFT JOIN workforce_assignments a ON a.origin='EMPLOYEE_TIMETABLE' GROUP BY s.last_value,s.is_called;
      SELECT setval('shift_schedules_id_seq', GREATEST(COALESCE(max(id),1),s.last_value),
        count(e.id)>0 OR s.is_called) FROM shift_schedules_id_seq s
        LEFT JOIN workforce_schedule_entries e ON e.entry_kind='SHIFT_SCHEDULE' GROUP BY s.last_value,s.is_called;
      SELECT setval('employee_work_schedules_id_seq', GREATEST(COALESCE(max(id),1),s.last_value),
        count(e.id)>0 OR s.is_called) FROM employee_work_schedules_id_seq s
        LEFT JOIN workforce_schedule_entries e ON e.entry_kind='PUBLISHED_EMPLOYEE_SCHEDULE' GROUP BY s.last_value,s.is_called;

      CREATE FUNCTION assign_workforce_assignment_key() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id IS NULL THEN
          NEW.id := nextval(CASE NEW.origin
            WHEN 'SHIFT_ASSIGNMENT' THEN 'shift_assignments_id_seq'::regclass
            WHEN 'EMPLOYEE_TIMETABLE' THEN 'employee_timetables_id_seq'::regclass
            ELSE 'workforce_scoped_assignment_id_seq'::regclass END);
        END IF;
        IF NEW.working_days IS NULL THEN
          NEW.working_days := CASE NEW.origin WHEN 'SCOPED' THEN ARRAY[1,2,3,4,5] ELSE ARRAY[0,1,2,3,4,5,6] END;
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER assign_workforce_assignment_key BEFORE INSERT ON workforce_assignments
        FOR EACH ROW EXECUTE FUNCTION assign_workforce_assignment_key();

      CREATE FUNCTION assign_workforce_schedule_entry_key() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.entry_kind='SHIFT_SCHEDULE' THEN
          NEW.id := COALESCE(NEW.id,nextval('shift_schedules_id_seq'));
          NEW.status := 'PUBLISHED';
        ELSE
          NEW.id := COALESCE(NEW.id,nextval('employee_work_schedules_id_seq'));
          NEW.source := COALESCE(NEW.source,'MANUAL');
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER assign_workforce_schedule_entry_key BEFORE INSERT ON workforce_schedule_entries
        FOR EACH ROW EXECUTE FUNCTION assign_workforce_schedule_entry_key();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        IF to_regclass('shift_assignments_pre_cutover') IS NULL THEN
          RAISE EXCEPTION 'Restore a verified pre-retirement backup before reverting workforce storage';
        END IF;
      END $$;
      DROP TRIGGER assign_workforce_schedule_entry_key ON workforce_schedule_entries;
      DROP FUNCTION assign_workforce_schedule_entry_key();
      ALTER TABLE workforce_schedule_entries ALTER COLUMN id SET DEFAULT nextval('employee_work_schedules_id_seq');
      DROP TRIGGER assign_workforce_assignment_key ON workforce_assignments;
      DROP FUNCTION assign_workforce_assignment_key();
      ALTER TABLE workforce_assignments ALTER COLUMN id SET DEFAULT nextval('workforce_scoped_assignment_id_seq'),
        ALTER COLUMN working_days SET DEFAULT ARRAY[1,2,3,4,5];
    `);
  }
}
