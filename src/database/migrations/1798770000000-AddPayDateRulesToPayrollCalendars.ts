import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payroll calendars move payment and cut-off dates off weekends and holidays
 * and can carry per-month rules; periods record why their dates moved and can
 * be overridden by HR.
 *
 * Existing calendars keep their generated dates (NO_ADJUSTMENT); new calendars
 * default to the previous working day. HR switches an existing calendar by
 * editing its rule, which recalculates its scheduled periods.
 */
export class AddPayDateRulesToPayrollCalendars1798770000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" ADD "non_working_day_rule" varchar(30) NOT NULL DEFAULT 'NO_ADJUSTMENT'`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" ALTER COLUMN "non_working_day_rule" SET DEFAULT 'PREVIOUS_WORKING_DAY'`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" ADD CONSTRAINT "CHK_payroll_calendar_non_working_day_rule" CHECK ("non_working_day_rule" IN ('PREVIOUS_WORKING_DAY', 'NEXT_WORKING_DAY', 'NO_ADJUSTMENT'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" ADD "month_rules" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "date_adjustments" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods"
        ADD "nominal_payment_day" smallint,
        ADD "nominal_cutoff_day" smallint`,
    );
    // The old generator had no adjustment rules. Its stored dates preserve
    // each period's original schedule, including earlier calendar extensions.
    await queryRunner.query(
      `UPDATE "payroll_periods"
       SET "nominal_payment_day" = EXTRACT(DAY FROM "payment_date")::smallint,
           "nominal_cutoff_day" = EXTRACT(DAY FROM "cutoff_date")::smallint`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "dates_overridden" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "override_reason" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "overridden_by_company_user_id" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" ADD "overridden_at" timestamptz`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "overridden_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "overridden_by_company_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "override_reason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "dates_overridden"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods" DROP COLUMN "date_adjustments"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_periods"
        DROP COLUMN "nominal_payment_day",
        DROP COLUMN "nominal_cutoff_day"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" DROP COLUMN "month_rules"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" DROP CONSTRAINT "CHK_payroll_calendar_non_working_day_rule"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_calendars" DROP COLUMN "non_working_day_rule"`,
    );
  }
}
