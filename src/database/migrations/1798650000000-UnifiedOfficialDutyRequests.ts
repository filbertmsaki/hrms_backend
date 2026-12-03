import { MigrationInterface, QueryRunner } from 'typeorm';

export class UnifiedOfficialDutyRequests1798650000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_business_trips
        ADD COLUMN location varchar(250),
        ADD COLUMN organizer varchar(200),
        ADD COLUMN field_start_at timestamptz,
        ADD COLUMN field_end_at timestamptz,
        ADD COLUMN field_managed boolean NOT NULL DEFAULT false;

      ALTER TABLE daily_activity_reports ADD COLUMN field_visit_snapshot jsonb;

      ALTER TABLE field_visit_plans
        ADD COLUMN official_duty_assignment_id integer UNIQUE
          REFERENCES attendance_business_trips(id) ON DELETE SET NULL,
        ADD COLUMN managed_from_duty boolean NOT NULL DEFAULT false,
        DROP CONSTRAINT "UQ_field_visit_plan_employee_date";
      CREATE UNIQUE INDEX "UQ_field_visit_plan_employee_date"
        ON field_visit_plans (company_id, employee_id, visit_date) WHERE NOT managed_from_duty;

      CREATE FUNCTION sync_field_plan_official_duty() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE activity_status varchar(30);
      BEGIN
        activity_status := CASE NEW.status
          WHEN 'DRAFT' THEN 'draft'
          WHEN 'SUBMITTED' THEN 'submitted'
          WHEN 'RETURNED' THEN 'rejected'
          WHEN 'REJECTED' THEN 'rejected'
          WHEN 'CANCELLED' THEN 'cancelled'
          ELSE 'approved'
        END;

        IF NEW.official_duty_assignment_id IS NULL THEN
          INSERT INTO attendance_business_trips (
            company_id, employee_id, activity_type, start_date, end_date,
            reason, status, approved_by_company_user_id, metadata,
            created_at, updated_at, field_managed
          ) VALUES (
            NEW.company_id, NEW.employee_id, 'FIELD_VISIT', NEW.visit_date, NEW.visit_date,
            NEW.plan_summary, activity_status, NEW.approved_by_company_user_id,
            json_build_object('approval_note', NEW.manager_comments, 'approved_at', NEW.approved_at),
            NEW.created_at, NEW.updated_at, true
          ) RETURNING id INTO NEW.official_duty_assignment_id;
        ELSE
          UPDATE attendance_business_trips SET
            start_date = NEW.visit_date, end_date = NEW.visit_date, reason = NEW.plan_summary,
            status = activity_status, approved_by_company_user_id = NEW.approved_by_company_user_id,
            metadata = json_build_object('approval_note', NEW.manager_comments, 'approved_at', NEW.approved_at),
            updated_at = NEW.updated_at
          WHERE id = NEW.official_duty_assignment_id AND company_id = NEW.company_id
            AND employee_id = NEW.employee_id AND field_managed = true;
        END IF;
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER sync_field_plan_official_duty
        BEFORE INSERT OR UPDATE OF status, visit_date, plan_summary, manager_comments, approved_at, approved_by_company_user_id
        ON field_visit_plans FOR EACH ROW EXECUTE FUNCTION sync_field_plan_official_duty();

      UPDATE field_visit_plans SET status = status WHERE official_duty_assignment_id IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM attendance_business_trips
          WHERE NOT field_managed AND (
            activity_type != 'BUSINESS_TRIP' OR location IS NOT NULL OR organizer IS NOT NULL
          )
        ) THEN
          RAISE EXCEPTION 'Back up and migrate unified activity records before reverting this migration.';
        END IF;
      END $$;
      DROP TRIGGER sync_field_plan_official_duty ON field_visit_plans;
      DROP FUNCTION sync_field_plan_official_duty();
      DROP INDEX "UQ_field_visit_plan_employee_date";
      ALTER TABLE field_visit_plans DROP COLUMN official_duty_assignment_id, DROP COLUMN managed_from_duty,
        ADD CONSTRAINT "UQ_field_visit_plan_employee_date" UNIQUE (company_id, employee_id, visit_date);
      ALTER TABLE daily_activity_reports DROP COLUMN field_visit_snapshot;
      DELETE FROM attendance_business_trips WHERE field_managed;
      ALTER TABLE attendance_business_trips DROP COLUMN field_managed,
        DROP COLUMN location, DROP COLUMN organizer, DROP COLUMN field_start_at, DROP COLUMN field_end_at;
    `);
  }
}
