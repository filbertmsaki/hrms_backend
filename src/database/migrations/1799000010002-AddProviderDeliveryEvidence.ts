import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddProviderDeliveryEvidence1799000010002 implements MigrationInterface {
  name = 'AddProviderDeliveryEvidence1799000010002';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE notification_delivery_attempts (
        delivery_id integer NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE,
        attempt_number integer NOT NULL,
        started_at timestamptz NOT NULL,
        finished_at timestamptz,
        status varchar(30) NOT NULL,
        outcome varchar(300),
        PRIMARY KEY (delivery_id, attempt_number)
      );
      CREATE TABLE notification_provider_receipts (
        provider varchar(16) NOT NULL,
        event_id varchar(160) NOT NULL,
        delivery_id integer NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        status varchar(30) NOT NULL,
        received_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, company_id, event_id)
      );
      CREATE INDEX notification_provider_receipts_delivery ON notification_provider_receipts(delivery_id);
      CREATE INDEX notification_deliveries_provider_ref ON notification_deliveries(channel, provider_message_id)
        WHERE provider_message_id IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX notification_deliveries_provider_ref;
      DROP TABLE notification_provider_receipts;
      DROP TABLE notification_delivery_attempts;
    `);
  }
}
