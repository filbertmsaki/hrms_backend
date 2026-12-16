import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CompletePayrollGeneralSettings1799000054000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_settings
        ADD COLUMN opening_period_start date,
        ADD COLUMN processing_lead_days smallint NOT NULL DEFAULT 0,
        ADD COLUMN automatic_preparer_id integer,
        ADD COLUMN run_reference_format varchar(60) NOT NULL DEFAULT 'RUN-{run}',
        ADD COLUMN rounding_mode varchar(15) NOT NULL DEFAULT 'HALF_UP',
        ADD CONSTRAINT "CHK_payroll_settings_processing_lead" CHECK (processing_lead_days BETWEEN 0 AND 31),
        ADD CONSTRAINT "CHK_payroll_settings_rounding_mode" CHECK (rounding_mode IN ('HALF_UP', 'HALF_EVEN', 'DOWN'))
    `);
    await queryRunner.query(`
      ALTER TABLE payroll_settings DROP CONSTRAINT "CHK_payroll_settings_precision";
      UPDATE payroll_settings SET decimal_precision = 2 WHERE decimal_precision > 2;
      ALTER TABLE payroll_settings ADD CONSTRAINT "CHK_payroll_settings_precision" CHECK (decimal_precision BETWEEN 0 AND 2);
    `);
    await queryRunner.query(`
      ALTER TABLE payroll_periods ADD COLUMN automatic_calculation_attempted_on date,
        ADD COLUMN automatic_calculation_error varchar(500);
      ALTER TABLE payroll_calendars ADD COLUMN inherit_company_days boolean NOT NULL DEFAULT false;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_periods DROP COLUMN automatic_calculation_error, DROP COLUMN automatic_calculation_attempted_on;
      ALTER TABLE payroll_calendars DROP COLUMN inherit_company_days;
      ALTER TABLE payroll_settings DROP CONSTRAINT "CHK_payroll_settings_precision",
        DROP COLUMN opening_period_start, DROP COLUMN processing_lead_days, DROP COLUMN automatic_preparer_id,
        DROP COLUMN run_reference_format, DROP COLUMN rounding_mode;
      ALTER TABLE payroll_settings ADD CONSTRAINT "CHK_payroll_settings_precision" CHECK (decimal_precision BETWEEN 0 AND 4);
    `);
  }
}
