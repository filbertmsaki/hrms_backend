import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDailyAssignmentsAndWorkingTimeRules1799000040000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE workforce_day_assignments (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL,
        employee_id integer NOT NULL,
        attendance_date date NOT NULL,
        kind text NOT NULL CHECK (kind IN ('SHIFT','ON_CALL','STANDBY')),
        shift_id integer,
        starts_at timestamptz,
        ends_at timestamptz,
        reason text NOT NULL,
        assigned_by integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        cancelled_by integer,
        cancelled_at timestamptz,
        FOREIGN KEY (company_id,employee_id) REFERENCES employees(company_id,id) ON DELETE CASCADE,
        FOREIGN KEY (company_id,shift_id) REFERENCES shifts(company_id,id) ON DELETE RESTRICT,
        CHECK ((kind='SHIFT' AND shift_id IS NOT NULL AND starts_at IS NULL AND ends_at IS NULL)
          OR (kind IN ('ON_CALL','STANDBY') AND shift_id IS NULL AND starts_at IS NOT NULL AND ends_at IS NOT NULL
             AND ends_at>starts_at AND ends_at<=starts_at+INTERVAL '24 hours')),
        CHECK ((cancelled_by IS NULL)=(cancelled_at IS NULL)),
        EXCLUDE USING gist (company_id WITH =,employee_id WITH =,tstzrange(starts_at,ends_at,'[)') WITH &&)
          WHERE (kind<>'SHIFT' AND cancelled_at IS NULL)
      );
      CREATE UNIQUE INDEX workforce_one_shift_per_day_definition ON workforce_day_assignments
        (company_id,employee_id,attendance_date,shift_id) WHERE kind='SHIFT' AND cancelled_at IS NULL;
      CREATE INDEX workforce_day_assignment_lookup ON workforce_day_assignments (company_id,employee_id,attendance_date)
        WHERE cancelled_at IS NULL;
      CREATE TRIGGER workforce_day_assignment_period_lock BEFORE INSERT OR UPDATE OR DELETE ON workforce_day_assignments
        FOR EACH ROW EXECUTE FUNCTION enforce_attendance_period_lock();
      CREATE FUNCTION invalidate_workforce_day_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP<>'INSERT' THEN
          PERFORM enqueue_attendance_source_change(OLD.company_id,OLD.employee_id,OLD.attendance_date,OLD.attendance_date,TG_TABLE_NAME);
        END IF;
        IF TG_OP<>'DELETE' THEN
          PERFORM enqueue_attendance_source_change(NEW.company_id,NEW.employee_id,NEW.attendance_date,NEW.attendance_date,TG_TABLE_NAME);
        END IF;
        RETURN NULL;
      END;
      $$;
      CREATE TRIGGER invalidate_workforce_day_assignment AFTER INSERT OR UPDATE OR DELETE ON workforce_day_assignments
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_day_assignment();

      CREATE TABLE workforce_working_time_rules (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        effective_on date NOT NULL,
        max_daily_minutes integer CHECK (max_daily_minutes BETWEEN 1 AND 1440),
        max_weekly_minutes integer CHECK (max_weekly_minutes BETWEEN 1 AND 10080),
        min_shift_rest_minutes integer CHECK (min_shift_rest_minutes BETWEEN 0 AND 2880),
        min_weekly_rest_minutes integer CHECK (min_weekly_rest_minutes BETWEEN 0 AND 10080),
        max_consecutive_days integer CHECK (max_consecutive_days BETWEEN 1 AND 31),
        max_daily_availability_minutes integer CHECK (max_daily_availability_minutes BETWEEN 1 AND 1440),
        on_call_counts_as_work boolean NOT NULL DEFAULT false,
        standby_counts_as_work boolean NOT NULL DEFAULT false,
        block_period boolean NOT NULL DEFAULT false,
        recorded_by integer NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX workforce_working_time_rule_lookup ON workforce_working_time_rules (company_id,effective_on DESC,id DESC);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE workforce_working_time_rules;
      DROP TABLE workforce_day_assignments;
      DROP FUNCTION invalidate_workforce_day_assignment();
    `);
  }
}
