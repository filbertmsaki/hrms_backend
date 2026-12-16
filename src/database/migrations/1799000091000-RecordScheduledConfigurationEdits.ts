import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Keeps the fields of a shift, work schedule or policy edit that starts on a
 * later date, and when those fields were written to the live record.
 */
export class RecordScheduledConfigurationEdits1799000091000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE workforce_configuration_versions
        ADD COLUMN changed_fields jsonb CHECK (changed_fields IS NULL OR jsonb_typeof(changed_fields)='object'),
        ADD COLUMN applied_at timestamptz;
      CREATE INDEX workforce_configuration_versions_to_apply ON workforce_configuration_versions (effective_on,id)
        WHERE changed_fields IS NOT NULL AND applied_at IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX workforce_configuration_versions_to_apply;
      ALTER TABLE workforce_configuration_versions DROP COLUMN changed_fields, DROP COLUMN applied_at;
    `);
  }
}
