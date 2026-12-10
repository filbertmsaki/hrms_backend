import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddScopedTimetableAssignments1798950000004 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_scope_assignments ADD COLUMN timetable_id integer REFERENCES timetables(id) ON DELETE RESTRICT;
      ALTER TABLE attendance_scope_assignments DROP CONSTRAINT attendance_scope_assignments_check;
      ALTER TABLE attendance_scope_assignments ADD CONSTRAINT attendance_scope_configuration
        CHECK ((shift_id IS NOT NULL OR policy_id IS NOT NULL OR timetable_id IS NOT NULL)
          AND (shift_id IS NULL OR timetable_id IS NULL));
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_scope_assignments DROP CONSTRAINT attendance_scope_configuration;
      ALTER TABLE attendance_scope_assignments DROP COLUMN timetable_id;
      ALTER TABLE attendance_scope_assignments ADD CONSTRAINT attendance_scope_assignments_check
        CHECK (shift_id IS NOT NULL OR policy_id IS NOT NULL);
    `);
  }
}
