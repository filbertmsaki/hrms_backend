import type { MigrationInterface, QueryRunner } from 'typeorm';

export class QueueKpiEmploymentReviews1798970000026 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE position_kpi_employment_reviews (
        company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id int NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        source_type varchar(20) NOT NULL CHECK (source_type IN ('HIRE', 'PROBATION', 'POSITION')),
        source_id int NOT NULL,
        effective_on date NOT NULL,
        PRIMARY KEY (company_id, employee_id, source_type, source_id, effective_on)
      );
      CREATE INDEX position_kpi_employment_reviews_recent ON position_kpi_employment_reviews (company_id, effective_on DESC);
      CREATE FUNCTION queue_hire_kpi_review() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE kind varchar; effective_date date;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.employment_status = 'active' THEN kind := 'HIRE'; END IF;
        ELSIF NEW.employment_status = 'active' AND OLD.employment_status IS DISTINCT FROM 'active' THEN
          kind := 'HIRE';
        ELSIF NEW.employment_status = 'active' AND NEW.primary_position_id IS DISTINCT FROM OLD.primary_position_id THEN
          kind := 'POSITION';
        END IF;
        IF kind IS NOT NULL THEN
          effective_date := CASE WHEN kind = 'HIRE' THEN NEW.hire_date END;
          INSERT INTO position_kpi_employment_reviews (company_id, employee_id, source_type, source_id, effective_on)
          VALUES (NEW.company_id, NEW.id, kind, COALESCE(NEW.primary_position_id, NEW.id),
            COALESCE(effective_date, (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date))
          ON CONFLICT DO NOTHING;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER queue_hire_kpi_review AFTER INSERT OR UPDATE OF employment_status, primary_position_id ON employees
        FOR EACH ROW EXECUTE FUNCTION queue_hire_kpi_review();
      CREATE FUNCTION queue_probation_kpi_review() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'CONFIRMED' AND NEW.final_decision = 'CONFIRMED'
          AND NEW.finalized_at IS NOT NULL AND OLD.finalized_at IS NULL THEN
          INSERT INTO position_kpi_employment_reviews (company_id, employee_id, source_type, source_id, effective_on)
          VALUES (NEW.company_id, NEW.employee_id, 'PROBATION', NEW.id,
            COALESCE(NEW.confirmation_date, (NEW.finalized_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date))
          ON CONFLICT DO NOTHING;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER queue_probation_kpi_review AFTER UPDATE OF finalized_at, status ON probation_cases
        FOR EACH ROW EXECUTE FUNCTION queue_probation_kpi_review();
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      DROP TRIGGER queue_probation_kpi_review ON probation_cases;
      DROP TRIGGER queue_hire_kpi_review ON employees;
      DROP FUNCTION queue_probation_kpi_review();
      DROP FUNCTION queue_hire_kpi_review();
      DROP TABLE position_kpi_employment_reviews;
    `);
  }
}
