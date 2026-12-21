import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNotificationAutomation1799000010001 implements MigrationInterface {
  name = 'AddNotificationAutomation1799000010001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE notification_automation_policies (
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        event_code varchar(80) NOT NULL,
        version integer NOT NULL CHECK (version > 0),
        enabled boolean NOT NULL,
        settings jsonb NOT NULL,
        updated_by integer REFERENCES company_users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, event_code)
      );
      CREATE TABLE notification_automation_policy_history (
        company_id integer NOT NULL,
        event_code varchar(80) NOT NULL,
        version integer NOT NULL,
        enabled boolean NOT NULL,
        settings jsonb NOT NULL,
        updated_by integer REFERENCES company_users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (company_id, event_code, version),
        FOREIGN KEY (company_id, event_code)
          REFERENCES notification_automation_policies(company_id, event_code) ON DELETE CASCADE
      );
      CREATE TABLE notification_automation_preferences (
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        member_id integer NOT NULL REFERENCES company_users(id) ON DELETE CASCADE,
        settings jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, member_id)
      );
      CREATE TABLE notification_occurrences (
        id serial PRIMARY KEY,
        company_id integer NOT NULL,
        event_code varchar(80) NOT NULL,
        member_id integer NOT NULL REFERENCES company_users(id) ON DELETE CASCADE,
        source_id varchar(100) NOT NULL,
        source_revision varchar(100) NOT NULL,
        slot_key varchar(80) NOT NULL,
        scheduled_at timestamptz NOT NULL,
        policy_version integer NOT NULL,
        notification_id integer REFERENCES notifications(id) ON DELETE SET NULL,
        state varchar(16) NOT NULL DEFAULT 'PENDING'
          CHECK (state IN ('PENDING', 'QUEUED', 'SUPPRESSED', 'CANCELLED')),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (company_id, event_code)
          REFERENCES notification_automation_policies(company_id, event_code) ON DELETE CASCADE,
        UNIQUE (company_id, event_code, member_id, source_id, source_revision, slot_key)
      );
      CREATE INDEX notification_occurrences_company_date
        ON notification_occurrences(company_id, scheduled_at DESC, id DESC);
      CREATE INDEX notification_occurrences_notification
        ON notification_occurrences(notification_id) WHERE notification_id IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE notification_occurrences;
      DROP TABLE notification_automation_preferences;
      DROP TABLE notification_automation_policy_history;
      DROP TABLE notification_automation_policies;
    `);
  }
}
