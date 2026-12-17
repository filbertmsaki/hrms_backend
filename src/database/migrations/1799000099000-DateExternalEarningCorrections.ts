import { MigrationInterface, QueryRunner } from 'typeorm';

export class DateExternalEarningCorrections1799000099000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE payroll_earning_source_corrections ADD COLUMN earned_on date',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM payroll_earning_source_corrections WHERE earned_on IS NOT NULL) AS used',
    )) as { used: boolean }[];
    if (row.used)
      throw new Error('Preserve recorded historical earning dates.');
    await runner.query(
      'ALTER TABLE payroll_earning_source_corrections DROP COLUMN earned_on',
    );
  }
}
