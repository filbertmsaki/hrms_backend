import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Per diem and other day-paid inputs keep the days and rate behind the amount. */
export class AddPayrollPeriodInputDailyRate1799000043000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE employee_payroll_period_inputs
        ADD COLUMN quantity numeric(6,2),
        ADD COLUMN rate numeric(18,2)
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE employee_payroll_period_inputs
        DROP COLUMN quantity,
        DROP COLUMN rate
    `);
  }
}
