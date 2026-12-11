import type { MigrationInterface, QueryRunner } from 'typeorm';

export class QueueKpiReviewAfterMovement1798970000018 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE position_kpi_movement_reviews (
        movement_id int PRIMARY KEY REFERENCES employee_movements(id) ON DELETE CASCADE,
        company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id int NOT NULL REFERENCES employees(id),
        position_id int REFERENCES positions(id), mapping_id int REFERENCES position_kpi_mapping_versions(id),
        effective_on date NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX position_kpi_movement_company ON position_kpi_movement_reviews(company_id, effective_on DESC);
      CREATE FUNCTION queue_position_kpi_movement_review() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO position_kpi_movement_reviews (movement_id, company_id, employee_id, position_id, mapping_id, effective_on)
        SELECT NEW.id, NEW.company_id, employee.id, employee.primary_position_id, mapping.id, NEW.effective_date
        FROM employees employee
        LEFT JOIN LATERAL (
          SELECT id FROM position_kpi_mapping_versions
          WHERE company_id = NEW.company_id AND position_id = employee.primary_position_id AND effective_from <= NEW.effective_date
          ORDER BY effective_from DESC LIMIT 1
        ) mapping ON true
        WHERE employee.company_id = NEW.company_id AND employee.id = NEW.employee_id
        ON CONFLICT (movement_id) DO NOTHING;
        RETURN NEW;
      END $$;
      CREATE TRIGGER position_kpi_review_on_movement
      AFTER UPDATE OF status ON employee_movements FOR EACH ROW
      WHEN (NEW.status = 'APPLIED' AND OLD.status IS DISTINCT FROM NEW.status
        AND NEW.movement_type IN ('PROMOTION','DEMOTION','POSITION_CHANGE','DEPARTMENT_TRANSFER','BRANCH_TRANSFER','COMPOSITE'))
      EXECUTE FUNCTION queue_position_kpi_movement_review();
    `);
  }

  async down(db: QueryRunner) {
    await db.query(
      'DROP TRIGGER position_kpi_review_on_movement ON employee_movements',
    );
    await db.query('DROP FUNCTION queue_position_kpi_movement_review()');
    await db.query('DROP TABLE position_kpi_movement_reviews');
  }
}
