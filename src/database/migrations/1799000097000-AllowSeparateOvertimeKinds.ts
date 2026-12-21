import { MigrationInterface, QueryRunner } from 'typeorm';

export class AllowSeparateOvertimeKinds1799000097000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP INDEX "UQ_payroll_overtime_request_active_date";
      CREATE UNIQUE INDEX "UQ_payroll_overtime_request_active_date"
        ON payroll_overtime_requests (company_id,employee_id,work_date,pay_kind) WHERE status<>'REJECTED';
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [mixed] =
      (await runner.query(`SELECT EXISTS (SELECT 1 FROM payroll_overtime_requests WHERE status<>'REJECTED'
      GROUP BY company_id,employee_id,work_date HAVING count(*)>1) AS exists`)) as {
        exists: boolean;
      }[];
    if (mixed.exists)
      throw new Error('Separate approved overtime requests must be retained.');
    await runner.query(`
      DROP INDEX "UQ_payroll_overtime_request_active_date";
      CREATE UNIQUE INDEX "UQ_payroll_overtime_request_active_date"
        ON payroll_overtime_requests (company_id,employee_id,work_date) WHERE status<>'REJECTED';
    `);
  }
}
