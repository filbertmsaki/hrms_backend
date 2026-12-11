import { MigrationInterface, QueryRunner } from 'typeorm';

export class StrengthenNotificationDelivery1799000010000 implements MigrationInterface {
  name = 'StrengthenNotificationDelivery1799000010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE notifications ADD COLUMN in_app_visible boolean NOT NULL DEFAULT true;
      ALTER TABLE notification_deliveries ADD COLUMN accepted_at timestamptz;
      ALTER TABLE notification_outbox_events ADD COLUMN next_attempt_at timestamptz;
      ALTER TABLE notification_rules ADD COLUMN template_code varchar(80);

      UPDATE notifications n SET in_app_visible = false
      WHERE EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.notification_id = n.id)
        AND NOT EXISTS (
          SELECT 1 FROM notification_deliveries d WHERE d.notification_id = n.id
            AND d.channel = 'IN_APP' AND d.status NOT IN ('SKIPPED', 'CANCELLED')
        );

      WITH previous AS (
        SELECT id, row_number() OVER (
          PARTITION BY company_id, receiver_company_user_id, dedupe_key
          ORDER BY (archived_at IS NULL) DESC, id DESC
        ) AS ordinal
        FROM notifications WHERE dedupe_key IS NOT NULL
      )
      UPDATE notifications n
      SET metadata = (COALESCE(n.metadata::jsonb, '{}'::jsonb)
        || jsonb_build_object('historical_dedupe_key', n.dedupe_key))::json,
        dedupe_key = NULL
      FROM previous WHERE previous.id = n.id AND previous.ordinal > 1;

      CREATE UNIQUE INDEX "UQ_notifications_recipient_deduplication"
        ON notifications(company_id, receiver_company_user_id, dedupe_key)
        WHERE dedupe_key IS NOT NULL;

      UPDATE notification_deliveries d
      SET status = 'ACCEPTED', accepted_at = delivered_at, delivered_at = NULL
      WHERE d.status = 'DELIVERED' AND d.channel IN ('EMAIL', 'SMS', 'PUSH')
        AND NOT EXISTS (
          SELECT 1 FROM notification_push_receipts r
          WHERE d.channel = 'PUSH' AND r.notification_delivery_id = d.id AND r.status = 'DELIVERED'
        );
      UPDATE notifications n SET delivery_status = 'ACCEPTED'
      FROM notification_deliveries d
      WHERE d.notification_id = n.id AND d.channel = n.delivery_channel
        AND d.status = 'ACCEPTED' AND n.delivery_status = 'DELIVERED';

      UPDATE notification_outbox_events SET next_attempt_at = now()
      WHERE status = 'FAILED';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX "UQ_notifications_recipient_deduplication";
      ALTER TABLE notifications DROP COLUMN in_app_visible;
      ALTER TABLE notification_deliveries DROP COLUMN accepted_at;
      ALTER TABLE notification_outbox_events DROP COLUMN next_attempt_at;
      ALTER TABLE notification_rules DROP COLUMN template_code;
    `);
  }
}
