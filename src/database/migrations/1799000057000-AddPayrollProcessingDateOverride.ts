import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPayrollProcessingDateOverride1799000057000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_periods ADD COLUMN processing_date_override date,
      ADD CONSTRAINT "CHK_payroll_period_processing_override"
        CHECK (processing_date_override BETWEEN cutoff_date AND payment_date)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE payroll_periods DROP COLUMN processing_date_override',
    );
  }
}
