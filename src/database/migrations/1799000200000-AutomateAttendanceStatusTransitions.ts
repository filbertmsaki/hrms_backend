import { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomateAttendanceStatusTransitions1799000200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_policies
        ADD COLUMN no_show_grace_minutes integer NOT NULL DEFAULT 0 CHECK (no_show_grace_minutes BETWEEN 0 AND 1440),
        ADD COLUMN missing_checkout_grace_minutes integer CHECK (missing_checkout_grace_minutes BETWEEN 0 AND 1440);

      CREATE INDEX attendance_pending_device_log_id ON hikvision_attendance_logs (id)
        WHERE processing_status IN ('PENDING', 'FAILED');
      CREATE INDEX attendance_pending_mobile_punch_id ON attendance_mobile_punches (id)
        WHERE NOT is_processed AND validation_status IN ('APPROVED', 'OVERRIDE_APPROVED');

      CREATE FUNCTION queue_attendance_review_transition() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        previous_pending boolean := false;
        next_pending boolean := false;
      BEGIN
        IF TG_TABLE_NAME = 'attendance_mobile_punches' THEN
          IF TG_OP <> 'INSERT' THEN previous_pending := OLD.validation_status = 'PENDING_OVERRIDE'; END IF;
          IF TG_OP <> 'DELETE' THEN next_pending := NEW.validation_status = 'PENDING_OVERRIDE'; END IF;
        ELSE
          IF TG_OP <> 'INSERT' THEN previous_pending := OLD.status IN ('submitted','pending_manager_approval','pending_hr_approval','returned_for_correction'); END IF;
          IF TG_OP <> 'DELETE' THEN next_pending := NEW.status IN ('submitted','pending_manager_approval','pending_hr_approval','returned_for_correction'); END IF;
        END IF;
        IF previous_pending IS DISTINCT FROM next_pending THEN
          IF next_pending THEN
            PERFORM enqueue_attendance_summary_source_change(NEW.company_id,NEW.employee_id,NEW.attendance_date,NEW.attendance_date,TG_TABLE_NAME);
          ELSE
            PERFORM enqueue_attendance_summary_source_change(OLD.company_id,OLD.employee_id,OLD.attendance_date,OLD.attendance_date,TG_TABLE_NAME);
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$;
      CREATE TRIGGER queue_attendance_review_transition AFTER INSERT OR UPDATE OF validation_status OR DELETE ON attendance_mobile_punches
        FOR EACH ROW EXECUTE FUNCTION queue_attendance_review_transition();
      CREATE TRIGGER queue_attendance_review_transition AFTER INSERT OR UPDATE OF status OR DELETE ON attendance_correction_requests
        FOR EACH ROW EXECUTE FUNCTION queue_attendance_review_transition();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER queue_attendance_review_transition ON attendance_correction_requests;
      DROP TRIGGER queue_attendance_review_transition ON attendance_mobile_punches;
      DROP FUNCTION queue_attendance_review_transition();
      DROP INDEX attendance_pending_mobile_punch_id;
      DROP INDEX attendance_pending_device_log_id;
      ALTER TABLE attendance_policies DROP COLUMN missing_checkout_grace_minutes, DROP COLUMN no_show_grace_minutes;
    `);
  }
}
