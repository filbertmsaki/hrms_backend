import { MigrationInterface, QueryRunner } from 'typeorm';

export class UnifyWorkforceAssignmentResolution1799000030000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE VIEW workforce_schedule_assignments AS
      SELECT id, company_id, scope_type, scope_id, shift_id, timetable_id, policy_id, working_days,
             effective_from, effective_to, NULL::integer AS rotation_group_id, false AS is_primary, 'SCOPED'::text AS origin,
             CASE scope_type WHEN 'EMPLOYEE' THEN 1 WHEN 'GROUP' THEN 4 WHEN 'DEPARTMENT' THEN 5
                  WHEN 'BRANCH' THEN 6 ELSE 7 END AS precedence
      FROM attendance_scope_assignments
      UNION ALL
      SELECT id, company_id, 'EMPLOYEE', employee_id, shift_id, NULL, NULL, ARRAY[0,1,2,3,4,5,6],
             effective_from, effective_to, rotation_group_id, is_primary, 'SHIFT_ASSIGNMENT', 2
      FROM shift_assignments WHERE status = 'ACTIVE'
      UNION ALL
      SELECT id, company_id, 'EMPLOYEE', employee_id, NULL, timetable_id, NULL, ARRAY[0,1,2,3,4,5,6],
             effective_from, effective_to, NULL, false, 'EMPLOYEE_TIMETABLE', 3
      FROM employee_timetables WHERE status = 'ACTIVE';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP VIEW workforce_schedule_assignments');
  }
}
