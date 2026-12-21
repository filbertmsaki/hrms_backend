import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExtendNotificationOperations1799000010007 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE training_program_versions ADD COLUMN requires_completion_approval boolean NOT NULL DEFAULT false;
      ALTER TABLE training_participants DROP CONSTRAINT training_participants_status_check;
      ALTER TABLE training_participants ALTER COLUMN status TYPE varchar(24);
      ALTER TABLE training_participants ADD CONSTRAINT training_participants_status_check
        CHECK (status IN ('REQUESTED','WAITLISTED','CONFIRMED','ATTENDED','PARTIAL','ABSENT','FAILED','COMPLETED','WITHDRAWN','CANCELLED','PENDING_COMPLETION'));
      ALTER TABLE notification_automation_policies ADD COLUMN inherited_group_key varchar(48);
      ALTER TABLE notification_automation_policy_history ADD COLUMN inherited_group_key varchar(48);
      CREATE TABLE notification_group_policy_defaults (
        group_key varchar(48) NOT NULL,
        event_code varchar(80) NOT NULL,
        version integer NOT NULL CHECK (version > 0),
        enabled boolean NOT NULL,
        settings jsonb NOT NULL,
        updated_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_key, event_code)
      );
      CREATE TABLE notification_group_policy_history (
        LIKE notification_group_policy_defaults INCLUDING DEFAULTS,
        PRIMARY KEY (group_key, event_code, version)
      );
      CREATE TABLE notification_group_reporting_grants (
        group_key varchar(48) NOT NULL,
        member_id integer NOT NULL REFERENCES company_users(id) ON DELETE CASCADE,
        granted_by_user_id integer REFERENCES users(id) ON DELETE SET NULL,
        granted_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_key, member_id)
      );
      CREATE TABLE notification_queue_incidents (
        company_id integer PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        incident_number integer NOT NULL DEFAULT 0,
        open_since timestamptz,
        last_checked_at timestamptz NOT NULL,
        oldest_pending_at timestamptz,
        pending_count integer NOT NULL DEFAULT 0
      );
      CREATE TABLE notification_birthday_greetings (
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        sender_member_id integer NOT NULL REFERENCES company_users(id) ON DELETE CASCADE,
        recipient_member_id integer NOT NULL REFERENCES company_users(id) ON DELETE CASCADE,
        occurrence_date date NOT NULL,
        sent_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, sender_member_id, recipient_member_id, occurrence_date)
      );
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN IF EXISTS (SELECT 1 FROM training_participants WHERE status = 'PENDING_COMPLETION')
        THEN RAISE EXCEPTION 'Finish pending training completion decisions before reverting'; END IF; END $$;
      ALTER TABLE training_participants DROP CONSTRAINT training_participants_status_check;
      ALTER TABLE training_participants ALTER COLUMN status TYPE varchar(16);
      ALTER TABLE training_participants ADD CONSTRAINT training_participants_status_check
        CHECK (status IN ('REQUESTED','WAITLISTED','CONFIRMED','ATTENDED','PARTIAL','ABSENT','FAILED','COMPLETED','WITHDRAWN','CANCELLED'));
      ALTER TABLE training_program_versions DROP COLUMN requires_completion_approval;
      DROP TABLE notification_birthday_greetings, notification_queue_incidents,
        notification_group_reporting_grants, notification_group_policy_history, notification_group_policy_defaults;
      ALTER TABLE notification_automation_policy_history DROP COLUMN inherited_group_key;
      ALTER TABLE notification_automation_policies DROP COLUMN inherited_group_key;
    `);
  }
}
