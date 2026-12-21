import { MigrationInterface, QueryRunner } from 'typeorm';

export class ReconcileWorkforceCutoverConflicts1799000035000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      LOCK TABLE workforce_assignments IN ACCESS EXCLUSIVE MODE;
      WITH equivalent AS (
        SELECT a.origin, a.id, to_jsonb(a) AS before_state,
          first_value(a.id) OVER (
            PARTITION BY a.company_id,a.scope_id,a.origin,a.shift_id,a.timetable_id,a.rotation_group_id,
              a.effective_from,a.effective_to,a.working_days
            ORDER BY a.is_primary DESC,a.id DESC
          ) AS retained_id
        FROM workforce_assignments a WHERE a.origin <> 'SCOPED' AND a.status = 'ACTIVE'
      ), deactivated AS (
        UPDATE workforce_assignments a SET status='INACTIVE', updated_at=now()
        FROM equivalent e WHERE a.origin=e.origin AND a.id=e.id AND e.id<>e.retained_id
        RETURNING a.company_id,a.origin,a.id,e.before_state,to_jsonb(a) AS after_state,e.retained_id
      )
      INSERT INTO attendance_schedule_audit_logs (company_id,entity_type,entity_id,action,before_state,after_state)
      SELECT company_id,origin,id,'CUTOVER_DUPLICATE',before_state,
        after_state || jsonb_build_object('retained_assignment_id',retained_id) FROM deactivated;

      CREATE VIEW workforce_override_conflicts AS
      SELECT a.company_id,a.employee_id,a.origin AS preferred_origin,a.origin_id AS preferred_source_id,
        b.origin AS overlapping_origin,b.origin_id AS overlapping_source_id,
        daterange(a.effective_from,a.effective_to,'[]') *
        daterange(b.effective_from,b.effective_to,'[]') AS shared_dates
      FROM workforce_schedule_overrides a
      JOIN workforce_schedule_overrides b ON b.company_id=a.company_id AND b.employee_id=a.employee_id
        AND (a.precedence < b.precedence OR
          (a.precedence=b.precedence AND (a.effective_from,a.schedule_date,a.recorded_at,a.id)>
            (b.effective_from,b.schedule_date,b.recorded_at,b.id)))
        AND b.revoked_at IS NULL
        AND daterange(a.effective_from,a.effective_to,'[]') && daterange(b.effective_from,b.effective_to,'[]')
      WHERE a.revoked_at IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP VIEW workforce_override_conflicts;
      LOCK TABLE workforce_assignments IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE workforce_assignments DISABLE TRIGGER enforce_workforce_assignment_write;
      WITH restored AS (
        UPDATE workforce_assignments a SET status='ACTIVE', updated_at=(audit.before_state->>'updated_at')::timestamptz
        FROM attendance_schedule_audit_logs audit
        WHERE audit.action='CUTOVER_DUPLICATE' AND audit.company_id=a.company_id
          AND audit.entity_type=a.origin AND audit.entity_id=a.id AND a.status='INACTIVE'
          AND a.updated_at=(audit.after_state->>'updated_at')::timestamptz
        RETURNING audit.id
      ) DELETE FROM attendance_schedule_audit_logs audit USING restored WHERE audit.id=restored.id;
      ALTER TABLE workforce_assignments ENABLE TRIGGER enforce_workforce_assignment_write;
    `);
  }
}
