import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddHrDevelopmentConnections1799000010008 implements MigrationInterface {
  name = 'AddHrDevelopmentConnections1799000010008';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE hr_evidence_providers
        ADD COLUMN connection_code varchar(60), ADD COLUMN poll_cursor varchar(500),
        ADD COLUMN next_poll_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN last_poll_at timestamptz, ADD COLUMN poll_status varchar(30),
        ADD COLUMN poll_attempts int NOT NULL DEFAULT 0;
      CREATE INDEX hr_evidence_provider_due_poll ON hr_evidence_providers (next_poll_at)
        WHERE purpose = 'KPI' AND active AND connection_code IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      DROP INDEX hr_evidence_provider_due_poll;
      ALTER TABLE hr_evidence_providers DROP COLUMN connection_code, DROP COLUMN poll_cursor,
        DROP COLUMN next_poll_at, DROP COLUMN last_poll_at, DROP COLUMN poll_status, DROP COLUMN poll_attempts;
    `);
  }
}
