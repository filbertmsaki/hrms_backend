import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomaticPayrollEnrollment1799000056000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_settings ADD COLUMN automatic_enrollment_preparer_id integer;
      ALTER TABLE payroll_settings ALTER COLUMN payroll_approval_required SET DEFAULT false;
      UPDATE payroll_settings settings SET payroll_approval_required = false
      WHERE payroll_approval_required AND NOT EXISTS (
        SELECT 1 FROM payroll_approval_workflows workflow
        JOIN payroll_approval_levels level ON level.workflow_id = workflow.id AND level.company_id = workflow.company_id
        WHERE workflow.company_id = settings.company_id AND workflow.workflow_type = 'PAYROLL_RUN'
          AND workflow.is_active AND level.name = 'Approval'
      );
      CREATE TABLE payroll_enrollment_schedule_attempts (
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        attempted_on date NOT NULL,
        PRIMARY KEY (company_id, employee_id)
      );
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE payroll_enrollment_schedule_attempts;
      ALTER TABLE payroll_settings DROP COLUMN automatic_enrollment_preparer_id;
      ALTER TABLE payroll_settings ALTER COLUMN payroll_approval_required SET DEFAULT true;
    `);
  }
}
