import { MigrationInterface, QueryRunner } from 'typeorm';

export class ScopeNotificationCompanyGroups1799000010004 implements MigrationInterface {
  name = 'ScopeNotificationCompanyGroups1799000010004';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      CREATE TABLE notification_company_groups (
        company_id integer PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        group_key varchar(48) NOT NULL,
        assigned_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX notification_company_groups_group ON notification_company_groups(group_key);
      CREATE TABLE notification_company_group_audit (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        previous_group_key varchar(48),
        new_group_key varchar(48),
        actor_user_id integer REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE notification_occurrences ADD COLUMN recipient_company_id integer
        REFERENCES companies(id) ON DELETE CASCADE;
      UPDATE notification_occurrences SET recipient_company_id = company_id;
      ALTER TABLE notification_occurrences ALTER COLUMN recipient_company_id SET NOT NULL;
      ALTER TABLE notification_occurrences
        ADD COLUMN cancelled_by integer REFERENCES company_users(id) ON DELETE SET NULL,
        ADD COLUMN cancelled_at timestamptz,
        ADD COLUMN cancellation_reason varchar(160);
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE notification_occurrences DROP COLUMN recipient_company_id,
        DROP COLUMN cancelled_by, DROP COLUMN cancelled_at, DROP COLUMN cancellation_reason;
      DROP TABLE notification_company_group_audit;
      DROP TABLE notification_company_groups;
    `);
  }
}
