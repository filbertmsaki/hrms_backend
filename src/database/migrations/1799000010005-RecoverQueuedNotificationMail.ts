import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecoverQueuedNotificationMail1799000010005 implements MigrationInterface {
  name = 'RecoverQueuedNotificationMail1799000010005';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE notification_mail_logs ADD COLUMN attempt_count integer NOT NULL DEFAULT 0,
        ADD COLUMN next_retry_at timestamptz;
      CREATE INDEX notification_mail_logs_retry ON notification_mail_logs(status, next_retry_at);
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      DROP INDEX notification_mail_logs_retry;
      ALTER TABLE notification_mail_logs DROP COLUMN attempt_count, DROP COLUMN next_retry_at;
    `);
  }
}
