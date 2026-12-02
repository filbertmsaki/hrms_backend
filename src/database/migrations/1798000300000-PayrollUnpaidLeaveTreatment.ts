import { MigrationInterface, QueryRunner } from 'typeorm';

export class PayrollUnpaidLeaveTreatment1798000300000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE payroll_leave_rules
      ADD COLUMN unpaid_treatment varchar(32) NOT NULL DEFAULT 'AFTER_TAX_DEDUCTION'
      CHECK (unpaid_treatment IN ('AFTER_TAX_DEDUCTION', 'REDUCE_BASIC_BEFORE_TAX'))`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE payroll_leave_rules DROP COLUMN unpaid_treatment',
    );
  }
}
