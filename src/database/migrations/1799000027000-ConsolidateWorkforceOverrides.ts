import { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsolidateWorkforceOverrides1799000027000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE workforce_schedule_overrides (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        origin varchar(30) NOT NULL CHECK (origin IN ('SHIFT_SCHEDULE', 'PUBLISHED_EMPLOYEE_SCHEDULE')),
        origin_id integer NOT NULL,
        override_type varchar(32),
        precedence integer NOT NULL,
        schedule_date date NOT NULL,
        effective_from date NOT NULL,
        effective_to date,
        shift_id integer,
        work_schedule_id integer,
        holiday_id integer,
        is_off_day boolean NOT NULL,
        remarks text,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        revoked_at timestamptz,
        CHECK (effective_to IS NULL OR effective_from <= effective_to)
      );

      CREATE UNIQUE INDEX workforce_current_override_origin
        ON workforce_schedule_overrides (origin, origin_id) WHERE revoked_at IS NULL;
      CREATE INDEX workforce_current_override_population
        ON workforce_schedule_overrides (company_id, employee_id, effective_from, effective_to) WHERE revoked_at IS NULL;

      INSERT INTO workforce_schedule_overrides (
        company_id, employee_id, origin, origin_id, override_type, precedence,
        schedule_date, effective_from, effective_to, shift_id, holiday_id, is_off_day, remarks, recorded_at
      ) SELECT company_id, employee_id, 'SHIFT_SCHEDULE', id,
          CASE WHEN generated_from_rotation THEN 'ROTATION' ELSE 'MANUAL' END, 10,
          schedule_date, effective_from, effective_to, COALESCE(override_shift_id, shift_id),
          holiday_id, is_off_day, remarks, updated_at AT TIME ZONE 'UTC'
        FROM shift_schedules;

      INSERT INTO workforce_schedule_overrides (
        company_id, employee_id, origin, origin_id, override_type, precedence,
        schedule_date, effective_from, effective_to, shift_id, work_schedule_id, is_off_day, remarks, recorded_at
      ) SELECT company_id, employee_id, 'PUBLISHED_EMPLOYEE_SCHEDULE', id, source, 20,
          schedule_date, schedule_date, schedule_date, shift_id, timetable_id, is_off_day, remarks,
          COALESCE(published_at, updated_at)
        FROM employee_work_schedules WHERE status = 'PUBLISHED';

      CREATE FUNCTION persist_workforce_override() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        before_row jsonb;
        after_row jsonb;
        tenant_id integer;
        person_id integer;
        source_kind varchar;
        effective_start date;
        effective_end date;
        day_date date;
        chosen_shift integer;
        schedule_id integer;
        assigned_holiday integer;
        off_day boolean;
        current_override workforce_schedule_overrides%ROWTYPE;
      BEGIN
        IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
        IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;

        tenant_id := COALESCE((after_row->>'company_id')::integer, (before_row->>'company_id')::integer);
        person_id := COALESCE((after_row->>'employee_id')::integer, (before_row->>'employee_id')::integer);
        source_kind := CASE WHEN TG_TABLE_NAME = 'shift_schedules' THEN 'SHIFT_SCHEDULE' ELSE 'PUBLISHED_EMPLOYEE_SCHEDULE' END;
        PERFORM pg_advisory_xact_lock(41956, tenant_id);

        SELECT * INTO current_override FROM workforce_schedule_overrides
        WHERE origin = source_kind AND origin_id = COALESCE((after_row->>'id')::integer, (before_row->>'id')::integer)
          AND revoked_at IS NULL;

        IF after_row IS NULL OR (source_kind = 'PUBLISHED_EMPLOYEE_SCHEDULE' AND after_row->>'status' <> 'PUBLISHED') THEN
          UPDATE workforce_schedule_overrides SET revoked_at = clock_timestamp() WHERE id = current_override.id;
          RETURN NULL;
        END IF;

        day_date := (after_row->>'schedule_date')::date;
        effective_start := CASE WHEN source_kind = 'SHIFT_SCHEDULE' THEN (after_row->>'effective_from')::date ELSE day_date END;
        effective_end := CASE WHEN source_kind = 'SHIFT_SCHEDULE' THEN (after_row->>'effective_to')::date ELSE day_date END;
        chosen_shift := COALESCE((after_row->>'override_shift_id')::integer, (after_row->>'shift_id')::integer);
        schedule_id := (after_row->>'timetable_id')::integer;
        assigned_holiday := (after_row->>'holiday_id')::integer;
        off_day := (after_row->>'is_off_day')::boolean;

        IF NOT EXISTS (SELECT 1 FROM employees e WHERE e.id = person_id AND e.company_id = tenant_id)
          OR (chosen_shift IS NOT NULL AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.id = chosen_shift AND s.company_id = tenant_id))
          OR (schedule_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM timetables t WHERE t.id = schedule_id AND t.company_id = tenant_id))
          OR (assigned_holiday IS NOT NULL AND NOT EXISTS (SELECT 1 FROM attendance_holidays h WHERE h.id = assigned_holiday AND h.company_id = tenant_id)) THEN
          RAISE EXCEPTION 'Schedule override references another company' USING ERRCODE = '23514';
        END IF;

        IF current_override.id IS NOT NULL AND
          (current_override.employee_id, current_override.effective_from, current_override.effective_to,
           current_override.shift_id, current_override.work_schedule_id, current_override.holiday_id, current_override.is_off_day)
          IS NOT DISTINCT FROM (person_id, effective_start, effective_end, chosen_shift, schedule_id, assigned_holiday, off_day) THEN
          UPDATE workforce_schedule_overrides SET remarks = after_row->>'remarks' WHERE id = current_override.id;
          RETURN NULL;
        END IF;

        IF EXISTS (
          SELECT 1 FROM workforce_schedule_overrides other
          WHERE other.company_id = tenant_id AND other.employee_id = person_id AND other.revoked_at IS NULL
            AND other.id IS DISTINCT FROM current_override.id
            AND daterange(other.effective_from, other.effective_to, '[]') && daterange(effective_start, effective_end, '[]')
        ) THEN
          RAISE EXCEPTION 'Schedule override overlaps an existing published override for this employee'
            USING ERRCODE = '23P01', CONSTRAINT = 'workforce_override_dates_exclusive';
        END IF;

        UPDATE workforce_schedule_overrides SET revoked_at = clock_timestamp() WHERE id = current_override.id;
        INSERT INTO workforce_schedule_overrides (
          company_id, employee_id, origin, origin_id, override_type, precedence,
          schedule_date, effective_from, effective_to, shift_id, work_schedule_id, holiday_id, is_off_day, remarks
        ) VALUES (tenant_id, person_id, source_kind, (after_row->>'id')::integer,
          COALESCE(after_row->>'source', CASE WHEN (after_row->>'generated_from_rotation')::boolean THEN 'ROTATION' ELSE 'MANUAL' END),
          CASE WHEN source_kind = 'SHIFT_SCHEDULE' THEN 10 ELSE 20 END,
          day_date, effective_start, effective_end, chosen_shift, schedule_id, assigned_holiday, off_day, after_row->>'remarks');
        RETURN NULL;
      END;
      $$;

      CREATE TRIGGER persist_workforce_override AFTER INSERT OR UPDATE OR DELETE ON shift_schedules
        FOR EACH ROW EXECUTE FUNCTION persist_workforce_override();
      CREATE TRIGGER persist_workforce_override AFTER INSERT OR UPDATE OR DELETE ON employee_work_schedules
        FOR EACH ROW EXECUTE FUNCTION persist_workforce_override();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER persist_workforce_override ON employee_work_schedules;
      DROP TRIGGER persist_workforce_override ON shift_schedules;
      DROP FUNCTION persist_workforce_override();
      DROP TABLE workforce_schedule_overrides;
    `);
  }
}
