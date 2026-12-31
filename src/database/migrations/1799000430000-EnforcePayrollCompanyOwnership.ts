import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnforcePayrollCompanyOwnership1799000430000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE payroll_calendars ADD CONSTRAINT "UQ_payroll_calendar_owner" UNIQUE (company_id, id);
      ALTER TABLE employee_bank_accounts ADD CONSTRAINT "UQ_employee_bank_account_owner" UNIQUE (employee_id, id);
      ALTER TABLE employee_compensation_versions
        ADD CONSTRAINT "UQ_employee_compensation_owner" UNIQUE (company_id, employee_id, id),
        ADD CONSTRAINT "FK_employee_compensation_owner" FOREIGN KEY (company_id, employee_id)
          REFERENCES employees(company_id, id) ON DELETE CASCADE;

      ALTER TABLE payroll_periods
        ADD CONSTRAINT "FK_payroll_period_calendar_owner" FOREIGN KEY (company_id, calendar_id)
          REFERENCES payroll_calendars(company_id, id) ON DELETE CASCADE;
      ALTER TABLE employee_payroll_enrollments
        ADD CONSTRAINT "FK_payroll_enrollment_employee_owner" FOREIGN KEY (company_id, employee_id)
          REFERENCES employees(company_id, id) ON DELETE CASCADE,
        ADD CONSTRAINT "FK_payroll_enrollment_calendar_owner" FOREIGN KEY (company_id, calendar_id)
          REFERENCES payroll_calendars(company_id, id) ON DELETE RESTRICT,
        ADD CONSTRAINT "FK_payroll_enrollment_bank_owner" FOREIGN KEY (employee_id, bank_account_id)
          REFERENCES employee_bank_accounts(employee_id, id) ON DELETE SET NULL (bank_account_id),
        ADD CONSTRAINT "FK_payroll_enrollment_compensation_owner" FOREIGN KEY (company_id, employee_id, compensation_version_id)
          REFERENCES employee_compensation_versions(company_id, employee_id, id) ON DELETE SET NULL (compensation_version_id);
      ALTER TABLE payroll_runs
        ADD CONSTRAINT "FK_payroll_run_period_owner" FOREIGN KEY (company_id, period_id)
          REFERENCES payroll_periods(company_id, id);
      ALTER TABLE employee_payroll_period_inputs
        ADD CONSTRAINT "FK_payroll_input_employee_owner" FOREIGN KEY (company_id, employee_id)
          REFERENCES employees(company_id, id),
        ADD CONSTRAINT "FK_payroll_input_period_owner" FOREIGN KEY (company_id, period_id)
          REFERENCES payroll_periods(company_id, id),
        ADD CONSTRAINT "FK_payroll_input_source_period_owner" FOREIGN KEY (company_id, source_period_id)
          REFERENCES payroll_periods(company_id, id);
      ALTER TABLE published_payslips
        ADD CONSTRAINT "FK_payslip_employee_owner" FOREIGN KEY (company_id, employee_id)
          REFERENCES employees(company_id, id) ON DELETE CASCADE;
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE published_payslips DROP CONSTRAINT "FK_payslip_employee_owner";
      ALTER TABLE employee_payroll_period_inputs
        DROP CONSTRAINT "FK_payroll_input_source_period_owner",
        DROP CONSTRAINT "FK_payroll_input_period_owner",
        DROP CONSTRAINT "FK_payroll_input_employee_owner";
      ALTER TABLE payroll_runs DROP CONSTRAINT "FK_payroll_run_period_owner";
      ALTER TABLE employee_payroll_enrollments
        DROP CONSTRAINT "FK_payroll_enrollment_compensation_owner",
        DROP CONSTRAINT "FK_payroll_enrollment_bank_owner",
        DROP CONSTRAINT "FK_payroll_enrollment_calendar_owner",
        DROP CONSTRAINT "FK_payroll_enrollment_employee_owner";
      ALTER TABLE payroll_periods DROP CONSTRAINT "FK_payroll_period_calendar_owner";
      ALTER TABLE employee_compensation_versions
        DROP CONSTRAINT "FK_employee_compensation_owner",
        DROP CONSTRAINT "UQ_employee_compensation_owner";
      ALTER TABLE employee_bank_accounts DROP CONSTRAINT "UQ_employee_bank_account_owner";
      ALTER TABLE payroll_calendars DROP CONSTRAINT "UQ_payroll_calendar_owner";
    `);
  }
}
