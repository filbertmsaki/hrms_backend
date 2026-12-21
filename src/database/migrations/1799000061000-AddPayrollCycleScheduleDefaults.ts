import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPayrollCycleScheduleDefaults1799000061000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_settings
        ADD COLUMN weekly_payment_day smallint NOT NULL DEFAULT 7,
        ADD COLUMN weekly_cutoff_day smallint NOT NULL DEFAULT 6,
        ADD COLUMN fortnightly_payment_day smallint NOT NULL DEFAULT 14,
        ADD COLUMN fortnightly_cutoff_day smallint NOT NULL DEFAULT 13,
        ADD CONSTRAINT "CHK_payroll_settings_weekly_days"
          CHECK (weekly_payment_day BETWEEN 1 AND 7 AND weekly_cutoff_day BETWEEN 1 AND weekly_payment_day),
        ADD CONSTRAINT "CHK_payroll_settings_fortnightly_days"
          CHECK (fortnightly_payment_day BETWEEN 1 AND 14 AND fortnightly_cutoff_day BETWEEN 1 AND fortnightly_payment_day);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE payroll_calendars SET inherit_company_days = false, version = version + 1, updated_at = now()
        WHERE inherit_company_days AND frequency IN ('WEEKLY', 'FORTNIGHTLY');
      ALTER TABLE payroll_settings
        DROP COLUMN weekly_payment_day,
        DROP COLUMN weekly_cutoff_day,
        DROP COLUMN fortnightly_payment_day,
        DROP COLUMN fortnightly_cutoff_day;
    `);
  }
}
