import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditNotificationOperatorActions1799000010006 implements MigrationInterface {
  name = 'AuditNotificationOperatorActions1799000010006';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      CREATE TABLE notification_delivery_operator_actions (
        id serial PRIMARY KEY,
        delivery_id integer NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        actor_company_user_id integer REFERENCES company_users(id) ON DELETE SET NULL,
        action varchar(40) NOT NULL,
        previous_status varchar(30) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX notification_delivery_operator_actions_delivery
        ON notification_delivery_operator_actions(delivery_id, created_at);
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(
      'DROP TABLE notification_delivery_operator_actions',
    );
  }
}
