import { MigrationInterface, QueryRunner } from 'typeorm';

export class VersionWorkforceCalendarsAndEmployment1799000037000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION workforce_company_today(tenant integer) RETURNS date LANGUAGE sql STABLE AS $$
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(z.name,'UTC'))::date
        FROM companies c LEFT JOIN pg_timezone_names z ON z.name = c.metadata->>'timezone'
        WHERE c.id=tenant;
      $$;

      CREATE TABLE workforce_holiday_versions (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        holiday_id integer NOT NULL,
        effective_on date NOT NULL,
        configuration jsonb,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX workforce_holiday_history_lookup ON workforce_holiday_versions
        (company_id,holiday_id,effective_on DESC,id DESC);
      INSERT INTO workforce_holiday_versions (company_id,holiday_id,effective_on,configuration)
      SELECT company_id,id,'-infinity'::date,to_jsonb(h)-'updated_at' FROM attendance_holidays h;

      CREATE FUNCTION capture_workforce_holiday() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        tenant integer := COALESCE(NEW.company_id, OLD.company_id);
        on_date date;
      BEGIN
        IF TG_OP='UPDATE' AND to_jsonb(NEW)-'updated_at'=to_jsonb(OLD)-'updated_at' THEN RETURN NULL; END IF;
        on_date := workforce_company_today(tenant);
        IF on_date IS NULL THEN RETURN NULL; END IF;
        INSERT INTO workforce_holiday_versions (company_id,holiday_id,effective_on,configuration)
        VALUES (tenant,COALESCE(NEW.id,OLD.id),on_date,
          CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW)-'updated_at' END);
        RETURN NULL;
      END;
      $$;
      CREATE TRIGGER capture_workforce_holiday AFTER INSERT OR UPDATE OR DELETE ON attendance_holidays
        FOR EACH ROW EXECUTE FUNCTION capture_workforce_holiday();

      CREATE TABLE workforce_employment_versions (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL,
        employee_id integer NOT NULL,
        effective_on date NOT NULL,
        hire_date date,
        exit_date date,
        employment_status text NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        superseded_at timestamptz,
        FOREIGN KEY (company_id,employee_id) REFERENCES employees(company_id,id) ON DELETE CASCADE
      );
      CREATE INDEX workforce_employment_history_lookup ON workforce_employment_versions
        (company_id,employee_id,effective_on DESC,id DESC) WHERE superseded_at IS NULL;
      INSERT INTO workforce_employment_versions (company_id,employee_id,effective_on,hire_date,exit_date,employment_status)
      SELECT company_id,id,'-infinity'::date,hire_date,exit_date,employment_status::text FROM employees WHERE company_id IS NOT NULL;

      CREATE FUNCTION workforce_employment_on(tenant integer, person integer, work_date date)
      RETURNS TABLE(hire_date date, exit_date date, employment_status text) LANGUAGE sql STABLE AS $$
        SELECT h.hire_date,h.exit_date,h.employment_status FROM workforce_employment_versions h
        WHERE h.company_id=tenant AND h.employee_id=person AND h.effective_on<=work_date AND h.superseded_at IS NULL
        ORDER BY h.effective_on DESC,h.id DESC LIMIT 1;
      $$;

      CREATE FUNCTION capture_workforce_employment() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        on_date date;
      BEGIN
        IF NEW.company_id IS NULL THEN RETURN NULL; END IF;
        IF TG_OP='UPDATE' AND (NEW.company_id,NEW.hire_date,NEW.exit_date,NEW.employment_status)
           IS NOT DISTINCT FROM (OLD.company_id,OLD.hire_date,OLD.exit_date,OLD.employment_status) THEN RETURN NULL; END IF;
        IF TG_OP='INSERT' OR OLD.company_id IS NULL THEN
          on_date := '-infinity'::date;
        ELSE
          on_date := COALESCE(NULLIF(current_setting('hrms.workforce_effective_date',true),'')::date,
            CASE
              WHEN NEW.hire_date IS DISTINCT FROM OLD.hire_date THEN NEW.hire_date
              WHEN NEW.exit_date IS DISTINCT FROM OLD.exit_date THEN NEW.exit_date + 1
            END,
            workforce_company_today(NEW.company_id));
          UPDATE workforce_employment_versions SET superseded_at=clock_timestamp()
          WHERE company_id=NEW.company_id AND employee_id=NEW.id AND superseded_at IS NULL AND effective_on>=on_date;
        END IF;
        INSERT INTO workforce_employment_versions (company_id,employee_id,effective_on,hire_date,exit_date,employment_status)
        VALUES (NEW.company_id,NEW.id,on_date,NEW.hire_date,NEW.exit_date,NEW.employment_status::text);
        IF TG_OP='UPDATE' THEN
          PERFORM enqueue_attendance_source_change(NEW.company_id,NEW.id,on_date,NULL,'workforce_employment_versions');
        END IF;
        RETURN NULL;
      END;
      $$;
      CREATE TRIGGER capture_workforce_employment AFTER INSERT OR UPDATE OF company_id,hire_date,exit_date,employment_status ON employees
        FOR EACH ROW EXECUTE FUNCTION capture_workforce_employment();

      ALTER TABLE workforce_configuration_versions ADD COLUMN scheduled_from_version_id bigint;
      ALTER TABLE workforce_configuration_versions ADD COLUMN scheduled_by integer;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE workforce_configuration_versions DROP COLUMN scheduled_from_version_id, DROP COLUMN scheduled_by;
      DROP TRIGGER capture_workforce_employment ON employees;
      DROP FUNCTION capture_workforce_employment();
      DROP FUNCTION workforce_employment_on(integer,integer,date);
      DROP TABLE workforce_employment_versions;
      DROP TRIGGER capture_workforce_holiday ON attendance_holidays;
      DROP FUNCTION capture_workforce_holiday();
      DROP TABLE workforce_holiday_versions;
      DROP FUNCTION workforce_company_today(integer);
    `);
  }
}
