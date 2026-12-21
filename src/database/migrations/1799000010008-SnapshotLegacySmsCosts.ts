import { MigrationInterface, QueryRunner } from 'typeorm';

export class SnapshotLegacySmsCosts1799000010008 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE sms_notification_logs
      ADD COLUMN segment_count smallint CHECK (segment_count BETWEEN 1 AND 6),
      ADD COLUMN estimated_cost numeric(16,6) CHECK (estimated_cost >= 0),
      ADD COLUMN cost_currency varchar(3) CHECK (cost_currency ~ '^[A-Z]{3}$'),
      ADD CONSTRAINT sms_cost_currency_required CHECK ((estimated_cost IS NULL) = (cost_currency IS NULL))`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE sms_notification_logs DROP CONSTRAINT sms_cost_currency_required,
      DROP COLUMN cost_currency, DROP COLUMN estimated_cost, DROP COLUMN segment_count`);
  }
}
