import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EnableSubmonthlyPayroll1799000058000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE statutory_scheme_versions ADD COLUMN pay_cycle_rules jsonb NOT NULL DEFAULT '[]';
      ALTER TABLE published_payslips DROP CONSTRAINT "UQ_published_payslip_employee_period";
      CREATE UNIQUE INDEX "UQ_published_payslip_run_employee"
        ON published_payslips (company_id, payroll_run_id, employee_id) WHERE payroll_run_id IS NOT NULL;
      CREATE UNIQUE INDEX "UQ_published_payslip_external_month"
        ON published_payslips (company_id, employee_id, period) WHERE payroll_run_id IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE published_payslips ADD CONSTRAINT "UQ_published_payslip_employee_period"
        UNIQUE (company_id, employee_id, period);
      DROP INDEX "UQ_published_payslip_run_employee";
      DROP INDEX "UQ_published_payslip_external_month";
      ALTER TABLE statutory_scheme_versions DROP COLUMN pay_cycle_rules;
    `);
  }
}
