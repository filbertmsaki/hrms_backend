import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUatStartingSalaryApprovalException1798830000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employee_compensation_versions
      ADD COLUMN uat_own_salary_approval_exception boolean NOT NULL DEFAULT false,
      ADD CONSTRAINT "CHK_uat_starting_salary_approval_exception"
      CHECK (NOT uat_own_salary_approval_exception OR
        (status = 'PENDING_APPROVAL' AND movement_id IS NULL AND assigned_approver_company_user_id IS NOT NULL))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employee_compensation_versions
      DROP CONSTRAINT "CHK_uat_starting_salary_approval_exception",
      DROP COLUMN uat_own_salary_approval_exception
    `);
  }
}
