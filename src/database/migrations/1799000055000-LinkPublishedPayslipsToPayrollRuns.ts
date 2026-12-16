import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkPublishedPayslipsToPayrollRuns1799000055000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE published_payslips ADD COLUMN payroll_run_id integer;
      UPDATE published_payslips slip SET payroll_run_id = run.id
      FROM payroll_runs run
      WHERE run.company_id = slip.company_id AND run.status = 'LOCKED'
        AND run.results @> jsonb_build_array(jsonb_build_object('publishedPayslipId', slip.id, 'employeeId', slip.employee_id));
      ALTER TABLE published_payslips ADD CONSTRAINT "FK_published_payslip_run"
        FOREIGN KEY (company_id, payroll_run_id) REFERENCES payroll_runs (company_id, id) ON DELETE CASCADE;
      CREATE INDEX "IDX_published_payslip_run" ON published_payslips(company_id, payroll_run_id);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE published_payslips DROP COLUMN payroll_run_id`,
    );
  }
}
