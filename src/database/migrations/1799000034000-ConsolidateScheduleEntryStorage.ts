import { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsolidateScheduleEntryStorage1799000034000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      LOCK TABLE shift_schedules, employee_work_schedules IN ACCESS EXCLUSIVE MODE;
      CREATE TABLE workforce_schedule_entries (
        entry_kind text NOT NULL DEFAULT 'PUBLISHED_EMPLOYEE_SCHEDULE'
          CHECK (entry_kind IN ('SHIFT_SCHEDULE','PUBLISHED_EMPLOYEE_SCHEDULE')),
        id integer NOT NULL DEFAULT nextval('employee_work_schedules_id_seq'),
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id integer NOT NULL,
        schedule_date date NOT NULL,
        effective_from date,
        effective_to date,
        shift_id integer,
        override_shift_id integer,
        timetable_id integer,
        holiday_id integer REFERENCES attendance_holidays(id) ON DELETE SET NULL,
        timetable_day_shift_option_id integer REFERENCES timetable_day_shift_options(id) ON DELETE SET NULL,
        generated_from_rotation boolean NOT NULL DEFAULT false,
        is_off_day boolean NOT NULL DEFAULT false,
        status varchar(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED')),
        source varchar(32),
        assigned_by integer,
        published_by integer,
        published_at timestamptz,
        remarks text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (entry_kind, id),
        FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE,
        FOREIGN KEY (company_id, shift_id) REFERENCES shifts(company_id, id) ON DELETE SET NULL (shift_id),
        FOREIGN KEY (company_id, override_shift_id) REFERENCES shifts(company_id, id) ON DELETE SET NULL (override_shift_id),
        FOREIGN KEY (company_id, timetable_id) REFERENCES timetables(company_id, id) ON DELETE SET NULL (timetable_id),
        CHECK (entry_kind <> 'SHIFT_SCHEDULE' OR (status='PUBLISHED' AND effective_from IS NOT NULL
          AND (effective_to IS NULL OR effective_to >= effective_from))),
        CHECK (entry_kind <> 'PUBLISHED_EMPLOYEE_SCHEDULE' OR source IS NOT NULL)
      );
      CREATE UNIQUE INDEX workforce_roster_employee_date ON workforce_schedule_entries (company_id, employee_id, schedule_date)
        WHERE entry_kind = 'PUBLISHED_EMPLOYEE_SCHEDULE';
      CREATE INDEX workforce_schedule_entry_population ON workforce_schedule_entries (company_id, employee_id, schedule_date);
      CREATE INDEX workforce_manual_override_range ON workforce_schedule_entries (company_id, employee_id, effective_from, effective_to)
        WHERE entry_kind = 'SHIFT_SCHEDULE';

      INSERT INTO workforce_schedule_entries (entry_kind,id,company_id,employee_id,schedule_date,effective_from,effective_to,
        shift_id,override_shift_id,holiday_id,generated_from_rotation,is_off_day,status,assigned_by,remarks,created_at,updated_at)
      SELECT 'SHIFT_SCHEDULE',id,company_id,employee_id,schedule_date,effective_from,effective_to,
        shift_id,override_shift_id,holiday_id,generated_from_rotation,is_off_day,'PUBLISHED',assigned_by,remarks,
        created_at AT TIME ZONE 'UTC',updated_at AT TIME ZONE 'UTC' FROM shift_schedules;
      INSERT INTO workforce_schedule_entries (id,company_id,employee_id,schedule_date,shift_id,timetable_id,
        timetable_day_shift_option_id,is_off_day,status,source,assigned_by,published_by,published_at,remarks,created_at,updated_at)
      SELECT id,company_id,employee_id,schedule_date,shift_id,timetable_id,timetable_day_shift_option_id,
        is_off_day,status,source,assigned_by,published_by,published_at,remarks,created_at,updated_at FROM employee_work_schedules;

      ALTER TABLE shift_schedules RENAME TO shift_schedules_pre_cutover;
      ALTER TABLE employee_work_schedules RENAME TO employee_work_schedules_pre_cutover;

      CREATE VIEW shift_schedules AS
      SELECT id, company_id, employee_id, shift_id, schedule_date, effective_from, effective_to, generated_from_rotation,
        override_shift_id, holiday_id, is_off_day, assigned_by, remarks, created_at, updated_at, entry_kind, status
      FROM workforce_schedule_entries WHERE entry_kind = 'SHIFT_SCHEDULE' WITH LOCAL CHECK OPTION;
      ALTER VIEW shift_schedules ALTER COLUMN id SET DEFAULT nextval('shift_schedules_id_seq'),
        ALTER COLUMN entry_kind SET DEFAULT 'SHIFT_SCHEDULE', ALTER COLUMN status SET DEFAULT 'PUBLISHED';

      CREATE VIEW employee_work_schedules AS
      SELECT id,company_id,employee_id,schedule_date,shift_id,timetable_id,timetable_day_shift_option_id,is_off_day,
        status,source,assigned_by,published_by,published_at,remarks,created_at,updated_at,entry_kind
      FROM workforce_schedule_entries WHERE entry_kind = 'PUBLISHED_EMPLOYEE_SCHEDULE' WITH LOCAL CHECK OPTION;
      ALTER VIEW employee_work_schedules ALTER COLUMN source SET DEFAULT 'MANUAL';

      DO $$
      BEGIN
        IF (SELECT COUNT(*) FROM shift_schedules) <> (SELECT COUNT(*) FROM shift_schedules_pre_cutover)
          OR (SELECT COUNT(*) FROM employee_work_schedules) <> (SELECT COUNT(*) FROM employee_work_schedules_pre_cutover)
        THEN RAISE EXCEPTION 'Workforce schedule entry cutover row count mismatch'; END IF;
      END;
      $$;
      TRUNCATE shift_schedules_pre_cutover, employee_work_schedules_pre_cutover;

      DO $$
      DECLARE
        function_sql text := pg_get_functiondef('persist_workforce_override()'::regprocedure);
        old_origin text := 'source_kind := CASE WHEN TG_TABLE_NAME = ''shift_schedules'' THEN ''SHIFT_SCHEDULE'' ELSE ''PUBLISHED_EMPLOYEE_SCHEDULE'' END;';
        new_origin text := 'source_kind := COALESCE(after_row->>''entry_kind'', before_row->>''entry_kind'',
          CASE WHEN TG_TABLE_NAME = ''shift_schedules'' THEN ''SHIFT_SCHEDULE'' ELSE ''PUBLISHED_EMPLOYEE_SCHEDULE'' END);';
      BEGIN
        IF strpos(function_sql, old_origin) = 0 THEN
          RAISE EXCEPTION 'Unexpected workforce override projection definition';
        END IF;
        EXECUTE replace(function_sql, old_origin, new_origin);
      END;
      $$;
      CREATE TRIGGER persist_workforce_override AFTER INSERT OR UPDATE OR DELETE ON workforce_schedule_entries
        FOR EACH ROW EXECUTE FUNCTION persist_workforce_override();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      LOCK TABLE workforce_schedule_entries IN ACCESS EXCLUSIVE MODE;
      DROP TRIGGER persist_workforce_override ON shift_schedules_pre_cutover;
      DROP TRIGGER persist_workforce_override ON employee_work_schedules_pre_cutover;
      INSERT INTO shift_schedules_pre_cutover (id,company_id,employee_id,shift_id,schedule_date,effective_from,effective_to,
        generated_from_rotation,override_shift_id,holiday_id,is_off_day,assigned_by,remarks,created_at,updated_at)
      SELECT id,company_id,employee_id,shift_id,schedule_date,effective_from,effective_to,generated_from_rotation,
        override_shift_id,holiday_id,is_off_day,assigned_by,remarks,created_at AT TIME ZONE 'UTC',updated_at AT TIME ZONE 'UTC'
      FROM shift_schedules;
      INSERT INTO employee_work_schedules_pre_cutover (id,company_id,employee_id,schedule_date,shift_id,timetable_id,
        timetable_day_shift_option_id,is_off_day,status,source,assigned_by,published_by,published_at,remarks,created_at,updated_at)
      SELECT id,company_id,employee_id,schedule_date,shift_id,timetable_id,timetable_day_shift_option_id,is_off_day,status,
        source,assigned_by,published_by,published_at,remarks,created_at,updated_at FROM employee_work_schedules;
      DROP VIEW shift_schedules, employee_work_schedules;
      ALTER TABLE shift_schedules_pre_cutover RENAME TO shift_schedules;
      ALTER TABLE employee_work_schedules_pre_cutover RENAME TO employee_work_schedules;
      DROP TABLE workforce_schedule_entries;
      DO $$
      DECLARE
        function_sql text := pg_get_functiondef('persist_workforce_override()'::regprocedure);
        old_origin text := 'source_kind := CASE WHEN TG_TABLE_NAME = ''shift_schedules'' THEN ''SHIFT_SCHEDULE'' ELSE ''PUBLISHED_EMPLOYEE_SCHEDULE'' END;';
        new_origin text := 'source_kind := COALESCE(after_row->>''entry_kind'', before_row->>''entry_kind'',
          CASE WHEN TG_TABLE_NAME = ''shift_schedules'' THEN ''SHIFT_SCHEDULE'' ELSE ''PUBLISHED_EMPLOYEE_SCHEDULE'' END);';
      BEGIN
        EXECUTE replace(function_sql, new_origin, old_origin);
      END;
      $$;
      CREATE TRIGGER persist_workforce_override AFTER INSERT OR UPDATE OR DELETE ON shift_schedules
        FOR EACH ROW EXECUTE FUNCTION persist_workforce_override();
      CREATE TRIGGER persist_workforce_override AFTER INSERT OR UPDATE OR DELETE ON employee_work_schedules
        FOR EACH ROW EXECUTE FUNCTION persist_workforce_override();
    `);
  }
}
