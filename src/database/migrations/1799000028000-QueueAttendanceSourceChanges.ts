import { MigrationInterface, QueryRunner } from 'typeorm';

export class QueueAttendanceSourceChanges1799000028000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE UNIQUE INDEX attendance_pending_workforce_recalculation
        ON attendance_recalculation_jobs (company_id, employee_id, date_from, date_to) NULLS NOT DISTINCT
        WHERE status = 'PENDING' AND reason = 'WORKFORCE_CHANGE';

      CREATE FUNCTION enqueue_attendance_source_change(
        tenant_id integer, person_id integer, start_on date, end_on date, source_name text
      ) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        IF tenant_id IS NULL OR start_on IS NULL THEN RETURN; END IF;
        IF NOT EXISTS (SELECT 1 FROM companies WHERE id = tenant_id) THEN RETURN; END IF;
        IF person_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM employees e WHERE e.id = person_id AND e.company_id = tenant_id
        ) THEN RETURN; END IF;

        -- Only materialized, editable dates can have stale results. The normal daily run
        -- builds results for dates that have yet to be processed.
        INSERT INTO attendance_recalculation_jobs (company_id, employee_id, date_from, date_to, reason, metadata)
        SELECT tenant_id, person_id, MIN(s.attendance_date), MAX(s.attendance_date),
          'WORKFORCE_CHANGE', json_build_object('refresh_mode', 'summaries_only', 'source', source_name)
        FROM attendance_daily_summaries s
        WHERE s.company_id = tenant_id AND (person_id IS NULL OR s.employee_id = person_id)
          AND s.finalized_at IS NULL AND s.attendance_date >= start_on
          AND (end_on IS NULL OR s.attendance_date <= end_on)
        HAVING COUNT(*) > 0
        ON CONFLICT (company_id, employee_id, date_from, date_to)
          WHERE status = 'PENDING' AND reason = 'WORKFORCE_CHANGE' DO NOTHING;
      END;
      $$;

      CREATE FUNCTION record_attendance_source_change() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        before_row jsonb;
        after_row jsonb;
        compared_fields text[];
        old_status text;
        new_status text;
      BEGIN
        IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
        IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;

        IF TG_TABLE_NAME IN ('leave_requests', 'attendance_business_trips') THEN
          compared_fields := ARRAY['company_id','employee_id','status','start_date','end_date','leave_type_id',
            'duration_type','half_day_session','start_time','end_time','activity_type','field_start_at','field_end_at'];
          IF NOT EXISTS (SELECT 1 FROM unnest(compared_fields) AS k
             WHERE before_row->k IS DISTINCT FROM after_row->k) THEN RETURN NULL; END IF;
          old_status := before_row->>'status';
          new_status := after_row->>'status';

          IF old_status = 'approved' THEN
            PERFORM enqueue_attendance_source_change((before_row->>'company_id')::integer,
              (before_row->>'employee_id')::integer, (before_row->>'start_date')::date,
              (before_row->>'end_date')::date, TG_TABLE_NAME);
          END IF;
          IF new_status = 'approved' THEN
            PERFORM enqueue_attendance_source_change((after_row->>'company_id')::integer,
              (after_row->>'employee_id')::integer, (after_row->>'start_date')::date,
              (after_row->>'end_date')::date, TG_TABLE_NAME);
          END IF;
        ELSIF TG_TABLE_NAME = 'workforce_schedule_overrides' THEN
          IF TG_OP = 'INSERT' OR before_row->>'revoked_at' IS DISTINCT FROM after_row->>'revoked_at' THEN
            PERFORM enqueue_attendance_source_change((after_row->>'company_id')::integer,
              (after_row->>'employee_id')::integer, (after_row->>'effective_from')::date,
              (after_row->>'effective_to')::date, TG_TABLE_NAME);
          END IF;
        ELSIF TG_TABLE_NAME = 'attendance_scope_assignments' THEN
          IF before_row IS NOT NULL THEN
            PERFORM enqueue_attendance_source_change((before_row->>'company_id')::integer,
              CASE WHEN before_row->>'scope_type' = 'EMPLOYEE' THEN (before_row->>'scope_id')::integer END,
              (before_row->>'effective_from')::date, (before_row->>'effective_to')::date, TG_TABLE_NAME);
          END IF;
          IF after_row IS NOT NULL THEN
            PERFORM enqueue_attendance_source_change((after_row->>'company_id')::integer,
              CASE WHEN after_row->>'scope_type' = 'EMPLOYEE' THEN (after_row->>'scope_id')::integer END,
              (after_row->>'effective_from')::date, (after_row->>'effective_to')::date, TG_TABLE_NAME);
          END IF;
        ELSIF TG_TABLE_NAME = 'workforce_configuration_versions' THEN
          PERFORM enqueue_attendance_source_change((after_row->>'company_id')::integer, NULL,
            (after_row->>'effective_on')::date, NULL, TG_TABLE_NAME);
        END IF;
        RETURN NULL;
      END;
      $$;

      CREATE TRIGGER record_attendance_source_change AFTER INSERT OR UPDATE OR DELETE ON leave_requests
        FOR EACH ROW EXECUTE FUNCTION record_attendance_source_change();
      CREATE TRIGGER record_attendance_source_change AFTER INSERT OR UPDATE OR DELETE ON attendance_business_trips
        FOR EACH ROW EXECUTE FUNCTION record_attendance_source_change();
      CREATE TRIGGER record_attendance_source_change AFTER INSERT OR UPDATE OR DELETE ON attendance_scope_assignments
        FOR EACH ROW EXECUTE FUNCTION record_attendance_source_change();
      CREATE TRIGGER record_attendance_source_change AFTER INSERT OR UPDATE OF revoked_at ON workforce_schedule_overrides
        FOR EACH ROW EXECUTE FUNCTION record_attendance_source_change();
      CREATE TRIGGER record_attendance_source_change AFTER INSERT ON workforce_configuration_versions
        FOR EACH ROW EXECUTE FUNCTION record_attendance_source_change();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER record_attendance_source_change ON workforce_configuration_versions;
      DROP TRIGGER record_attendance_source_change ON workforce_schedule_overrides;
      DROP TRIGGER record_attendance_source_change ON attendance_scope_assignments;
      DROP TRIGGER record_attendance_source_change ON attendance_business_trips;
      DROP TRIGGER record_attendance_source_change ON leave_requests;
      DROP FUNCTION record_attendance_source_change();
      DROP FUNCTION enqueue_attendance_source_change(integer, integer, date, date, text);
      DROP INDEX attendance_pending_workforce_recalculation;
    `);
  }
}
