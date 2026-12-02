import { MigrationInterface, QueryRunner } from 'typeorm';

export class PayrollSetupAndPaymentDates1798000400000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE payroll_calendars ADD COLUMN payment_day_adjustment varchar(20) NOT NULL DEFAULT 'NONE'
      CHECK (payment_day_adjustment IN ('NONE','PREVIOUS_WORKDAY','NEXT_WORKDAY'))`);
    await runner.query(`CREATE TABLE payroll_setup_progress (
      company_id integer PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      current_step smallint NOT NULL DEFAULT 1 CHECK (current_step BETWEEN 1 AND 12),
      activated_run_id integer REFERENCES payroll_runs(id), activated_hash varchar(128),
      activated_at timestamptz, activated_by integer,
      requires_activation boolean NOT NULL DEFAULT true)`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE payroll_setup_progress');
    await runner.query(
      'ALTER TABLE payroll_calendars DROP COLUMN payment_day_adjustment',
    );
  }
}
