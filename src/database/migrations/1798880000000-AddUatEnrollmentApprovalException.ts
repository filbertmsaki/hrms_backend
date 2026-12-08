import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUatEnrollmentApprovalException1798880000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employee_payroll_enrollments
      ADD COLUMN uat_own_approval_company_user_id integer
      CONSTRAINT "FK_enrollment_uat_own_approval_company_user"
        REFERENCES company_users(id) ON DELETE SET NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employee_payroll_enrollments
      DROP COLUMN uat_own_approval_company_user_id
    `);
  }
}
