import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddConsolidatedSalaryBasis1799000069000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      'ALTER TABLE salary_components ADD COLUMN include_in_consolidated_salary boolean NOT NULL DEFAULT false',
    );
    await runner.query(
      `UPDATE salary_components SET include_in_consolidated_salary=true WHERE code='BASIC' AND category='EARNING'`,
    );
  }

  async down(runner: QueryRunner) {
    const [{ used }]: { used: boolean }[] = (await runner.query(`SELECT EXISTS (
      SELECT 1 FROM statutory_scheme_versions WHERE calculation_base='CONSOLIDATED_SALARY'
      UNION ALL SELECT 1 FROM salary_components WHERE include_in_consolidated_salary AND code <> 'BASIC'
      UNION ALL SELECT 1 FROM payroll_earning_rules WHERE settings @> '{"includeInConsolidatedSalary":true}') AS used`)) as {
      used: boolean;
    }[];
    if (used)
      throw new Error(
        'Consolidated salary settings exist. Use a forward migration.',
      );
    await runner.query(
      'ALTER TABLE salary_components DROP COLUMN include_in_consolidated_salary',
    );
  }
}
