import { MigrationInterface, QueryRunner } from 'typeorm';

export class KpiActivityAggregation1798970000000 implements MigrationInterface {
  name = 'KpiActivityAggregation1798970000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "ALTER TABLE phase1a_kpi_definition_versions ADD COLUMN activity_aggregation varchar(12) NOT NULL DEFAULT 'manual'",
    );
    await queryRunner.query(
      "ALTER TABLE phase1a_kpi_templates ADD COLUMN activity_aggregation varchar(12) NOT NULL DEFAULT 'manual'",
    );
    await queryRunner.query(
      'ALTER TABLE daily_activity_entries ADD COLUMN kpi_measurement jsonb NULL',
    );
    await queryRunner.query(
      "ALTER TABLE phase1a_kpi_definition_versions ADD CONSTRAINT chk_kpi_version_activity_aggregation CHECK (activity_aggregation IN ('manual', 'sum', 'ratio'))",
    );
    await queryRunner.query(
      "ALTER TABLE phase1a_kpi_templates ADD CONSTRAINT chk_kpi_template_activity_aggregation CHECK (activity_aggregation IN ('manual', 'sum', 'ratio'))",
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE phase1a_kpi_templates DROP CONSTRAINT chk_kpi_template_activity_aggregation',
    );
    await queryRunner.query(
      'ALTER TABLE phase1a_kpi_definition_versions DROP CONSTRAINT chk_kpi_version_activity_aggregation',
    );
    await queryRunner.query(
      'ALTER TABLE daily_activity_entries DROP COLUMN kpi_measurement',
    );
    await queryRunner.query(
      'ALTER TABLE phase1a_kpi_templates DROP COLUMN activity_aggregation',
    );
    await queryRunner.query(
      'ALTER TABLE phase1a_kpi_definition_versions DROP COLUMN activity_aggregation',
    );
  }
}
