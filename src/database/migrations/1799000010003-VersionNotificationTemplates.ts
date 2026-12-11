import { MigrationInterface, QueryRunner } from 'typeorm';

export class VersionNotificationTemplates1799000010003 implements MigrationInterface {
  name = 'VersionNotificationTemplates1799000010003';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE notification_templates ADD COLUMN version integer NOT NULL DEFAULT 1;
      CREATE TABLE notification_template_versions (
        template_id integer NOT NULL REFERENCES notification_templates(id) ON DELETE CASCADE,
        version integer NOT NULL,
        snapshot jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (template_id, version)
      );

      INSERT INTO notification_template_versions(template_id, version, snapshot)
      SELECT id, version, to_jsonb(notification_templates) FROM notification_templates;

      CREATE FUNCTION bump_notification_template_version() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF ROW(NEW.title, NEW.email_subject, NEW.system_message, NEW.email_body, NEW.mobile_message,
            NEW.available_variables, NEW.status)
          IS DISTINCT FROM ROW(OLD.title, OLD.email_subject, OLD.system_message, OLD.email_body, OLD.mobile_message,
            OLD.available_variables, OLD.status) THEN
          NEW.version = OLD.version + 1;
        ELSE
          NEW.version = OLD.version;
        END IF;
        RETURN NEW;
      END
      $$;

      CREATE FUNCTION record_notification_template_version() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO notification_template_versions(template_id, version, snapshot)
        VALUES (NEW.id, NEW.version, to_jsonb(NEW)) ON CONFLICT DO NOTHING;
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER notification_templates_update_version BEFORE UPDATE ON notification_templates
        FOR EACH ROW EXECUTE FUNCTION bump_notification_template_version();
      CREATE TRIGGER notification_templates_record_version AFTER INSERT OR UPDATE ON notification_templates
        FOR EACH ROW EXECUTE FUNCTION record_notification_template_version();
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      DROP TRIGGER notification_templates_record_version ON notification_templates;
      DROP TRIGGER notification_templates_update_version ON notification_templates;
      DROP FUNCTION record_notification_template_version();
      DROP FUNCTION bump_notification_template_version();
      DROP TABLE notification_template_versions;
      ALTER TABLE notification_templates DROP COLUMN version;
    `);
  }
}
