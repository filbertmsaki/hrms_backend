import { MigrationInterface, QueryRunner } from 'typeorm';

export class MaterializeEmployeeDailyPlans1799000039000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE workforce_daily_plans (
        company_id integer NOT NULL,
        employee_id integer NOT NULL,
        attendance_date date NOT NULL,
        schedule_snapshot jsonb NOT NULL CHECK (jsonb_typeof(schedule_snapshot)='object'),
        generated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        stale boolean NOT NULL DEFAULT false,
        PRIMARY KEY (company_id, employee_id, attendance_date),
        FOREIGN KEY (company_id,employee_id) REFERENCES employees(company_id,id) ON DELETE CASCADE
      );
      CREATE INDEX workforce_daily_plan_date ON workforce_daily_plans (company_id,attendance_date,employee_id);
      INSERT INTO workforce_daily_plans (company_id,employee_id,attendance_date,schedule_snapshot)
      SELECT company_id,employee_id,attendance_date,schedule_snapshot
      FROM attendance_daily_summaries WHERE schedule_snapshot IS NOT NULL;

      CREATE TRIGGER workforce_daily_plan_period_lock BEFORE INSERT OR UPDATE OR DELETE ON workforce_daily_plans
        FOR EACH ROW EXECUTE FUNCTION enforce_attendance_period_lock();

      ALTER FUNCTION enqueue_attendance_source_change(integer,integer,date,date,text)
        RENAME TO enqueue_attendance_summary_source_change;
      CREATE FUNCTION enqueue_attendance_source_change(
        tenant_id integer, person_id integer, start_on date, end_on date, source_name text
      ) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        IF tenant_id IS NULL OR start_on IS NULL THEN RETURN; END IF;
        PERFORM pg_advisory_xact_lock_shared(41951, tenant_id);
        PERFORM pg_advisory_xact_lock(41957, tenant_id);
        UPDATE workforce_daily_plans plan SET stale=true
        WHERE plan.company_id=tenant_id AND (person_id IS NULL OR plan.employee_id=person_id)
          AND plan.attendance_date>=start_on AND (end_on IS NULL OR plan.attendance_date<=end_on)
          AND NOT plan.stale AND NOT EXISTS (
            SELECT 1 FROM attendance_periods p WHERE p.company_id=tenant_id AND p.status='LOCKED'
              AND plan.attendance_date BETWEEN p.start_date AND p.end_date
          );
        PERFORM enqueue_attendance_summary_source_change(tenant_id,person_id,start_on,end_on,source_name);
      END;
      $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP FUNCTION enqueue_attendance_source_change(integer,integer,date,date,text);
      ALTER FUNCTION enqueue_attendance_summary_source_change(integer,integer,date,date,text)
        RENAME TO enqueue_attendance_source_change;
      DROP TABLE workforce_daily_plans;
    `);
  }
}
