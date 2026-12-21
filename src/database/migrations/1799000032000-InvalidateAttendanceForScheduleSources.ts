import { MigrationInterface, QueryRunner } from 'typeorm';

export class InvalidateAttendanceForScheduleSources1799000032000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION enqueue_workforce_schedule_source(source_name text, source_row jsonb)
      RETURNS void LANGUAGE plpgsql AS $$
      DECLARE
        tenant_id integer := (source_row->>'company_id')::integer;
        person_id integer := (source_row->>'employee_id')::integer;
        starts_on date;
        ends_on date;
      BEGIN
        IF source_name IN ('shift_assignments', 'employee_timetables') THEN
          IF source_row->>'status' <> 'ACTIVE' THEN RETURN; END IF;
          starts_on := (source_row->>'effective_from')::date;
          ends_on := (source_row->>'effective_to')::date;
        ELSIF source_name = 'attendance_work_from_home_requests' THEN
          IF source_row->>'status' <> 'APPROVED' THEN RETURN; END IF;
          starts_on := (source_row->>'start_date')::date;
          ends_on := (source_row->>'end_date')::date;
        ELSE
          IF (source_row->>'is_recurring')::boolean THEN
            starts_on := '-infinity'::date;
          ELSE
            starts_on := COALESCE(source_row->>'date', source_row->>'holiday_date')::date;
            ends_on := starts_on;
          END IF;
        END IF;
        PERFORM enqueue_attendance_source_change(tenant_id, person_id, starts_on, ends_on, source_name);
      END;
      $$;

      CREATE FUNCTION invalidate_workforce_schedule_source() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' AND to_jsonb(OLD) - 'updated_at' = to_jsonb(NEW) - 'updated_at' THEN
          RETURN NULL;
        END IF;
        IF TG_OP <> 'INSERT' THEN PERFORM enqueue_workforce_schedule_source(TG_TABLE_NAME, to_jsonb(OLD)); END IF;
        IF TG_OP <> 'DELETE' THEN PERFORM enqueue_workforce_schedule_source(TG_TABLE_NAME, to_jsonb(NEW)); END IF;
        RETURN NULL;
      END;
      $$;

      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON shift_assignments
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON employee_timetables
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON attendance_work_from_home_requests
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON attendance_holidays
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON holidays
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER invalidate_workforce_schedule_source ON holidays;
      DROP TRIGGER invalidate_workforce_schedule_source ON attendance_holidays;
      DROP TRIGGER invalidate_workforce_schedule_source ON attendance_work_from_home_requests;
      DROP TRIGGER invalidate_workforce_schedule_source ON employee_timetables;
      DROP TRIGGER invalidate_workforce_schedule_source ON shift_assignments;
      DROP FUNCTION invalidate_workforce_schedule_source();
      DROP FUNCTION enqueue_workforce_schedule_source(text, jsonb);
    `);
  }
}
