import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permission = {
  name: 'notifications:broadcast',
  displayName: 'Send company broadcasts',
  description:
    'Queue announcements for active employees across the active company using enabled notification channels.',
};

export class AddCompanyNotificationBroadcasts1799000410000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await ensurePermissions(queryRunner, [permission]);
    await queryRunner.query(`
      CREATE TABLE notification_broadcasts (
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        request_id uuid NOT NULL,
        sender_company_user_id integer REFERENCES company_users(id) ON DELETE SET NULL,
        title varchar(120) NOT NULL,
        message varchar(1000) NOT NULL,
        recipient_count integer NOT NULL CHECK (recipient_count > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, request_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX idx_notification_broadcast_history ON notification_broadcasts (company_id, created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query('DROP TABLE notification_broadcasts');
    await removePermissions(queryRunner, [permission.name]);
  }
}
