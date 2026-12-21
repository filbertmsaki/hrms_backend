import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPositionKpiMappings1798970000017 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE position_kpi_mapping_versions (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        position_id int NOT NULL REFERENCES positions(id), template_id int NOT NULL REFERENCES phase2_scorecard_templates(id),
        effective_from date NOT NULL, job_purpose text NOT NULL, responsibilities jsonb NOT NULL,
        created_by int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,position_id,effective_from)
      );
      ALTER TABLE phase1a_kpi_assignments ADD COLUMN acknowledged_at timestamptz;
    `);
  }

  async down(db: QueryRunner) {
    await db.query(
      'ALTER TABLE phase1a_kpi_assignments DROP COLUMN acknowledged_at',
    );
    await db.query('DROP TABLE position_kpi_mapping_versions');
  }
}
