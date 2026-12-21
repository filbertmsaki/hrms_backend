import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnforceScheduleAssignmentIntegrity1799000024000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE EXTENSION IF NOT EXISTS btree_gist;

      ALTER TABLE shifts ADD CONSTRAINT shift_company_identity UNIQUE (company_id, id);
      ALTER TABLE timetables ADD CONSTRAINT timetable_company_identity UNIQUE (company_id, id);
      ALTER TABLE attendance_policies ADD CONSTRAINT attendance_policy_company_identity UNIQUE (company_id, id);

      ALTER TABLE attendance_scope_assignments
        ADD CONSTRAINT assignment_shift_company FOREIGN KEY (company_id, shift_id)
          REFERENCES shifts(company_id, id),
        ADD CONSTRAINT assignment_schedule_company FOREIGN KEY (company_id, timetable_id)
          REFERENCES timetables(company_id, id),
        ADD CONSTRAINT assignment_policy_company FOREIGN KEY (company_id, policy_id)
          REFERENCES attendance_policies(company_id, id),
        ADD CONSTRAINT assignment_schedule_dates_exclusive EXCLUDE USING gist (
          company_id WITH =, scope_type WITH =, scope_id WITH =,
          daterange(effective_from, effective_to, '[]') WITH &&
        ) WHERE (shift_id IS NOT NULL OR timetable_id IS NOT NULL),
        ADD CONSTRAINT assignment_policy_dates_exclusive EXCLUDE USING gist (
          company_id WITH =, scope_type WITH =, scope_id WITH =,
          daterange(effective_from, effective_to, '[]') WITH &&
        ) WHERE (policy_id IS NOT NULL);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_scope_assignments
        DROP CONSTRAINT assignment_policy_dates_exclusive,
        DROP CONSTRAINT assignment_schedule_dates_exclusive,
        DROP CONSTRAINT assignment_policy_company,
        DROP CONSTRAINT assignment_schedule_company,
        DROP CONSTRAINT assignment_shift_company;
      ALTER TABLE attendance_policies DROP CONSTRAINT attendance_policy_company_identity;
      ALTER TABLE timetables DROP CONSTRAINT timetable_company_identity;
      ALTER TABLE shifts DROP CONSTRAINT shift_company_identity;
    `);
  }
}
