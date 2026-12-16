import { MigrationInterface, QueryRunner } from 'typeorm';

export class DatePayrollEarningsInputs1799000067000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE employee_payroll_period_inputs ADD COLUMN earned_on date',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    const [{ used }]: { used: boolean }[] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM employee_payroll_period_inputs WHERE earned_on IS NOT NULL) AS used',
    )) as { used: boolean }[];
    if (used)
      throw new Error(
        'Dated payroll input evidence exists. Use a forward migration.',
      );
    await runner.query(
      'ALTER TABLE employee_payroll_period_inputs DROP COLUMN earned_on',
    );
  }
}
