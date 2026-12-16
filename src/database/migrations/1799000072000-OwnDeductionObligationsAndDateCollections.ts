import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OwnDeductionObligationsAndDateCollections1799000072000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE payroll_deduction_obligation_owners (
        company_id integer NOT NULL,
        employee_id integer NOT NULL,
        obligation_reference varchar(150) NOT NULL,
        source_type varchar(16) NOT NULL,
        source_key varchar(120) NOT NULL,
        PRIMARY KEY (company_id,employee_id,obligation_reference),
        FOREIGN KEY (company_id,employee_id,source_type,source_key)
          REFERENCES payroll_deduction_obligation_links(company_id,employee_id,source_type,source_key)
      );
      ALTER TABLE payroll_deduction_payables ADD COLUMN collected_on date;
    `);
  }

  async down(runner: QueryRunner) {
    const [{ used }] = await runner.manager.query<
      { used: boolean }[]
    >(`SELECT EXISTS (
      SELECT 1 FROM payroll_deduction_obligation_owners UNION ALL SELECT 1 FROM payroll_deduction_payables WHERE collected_on IS NOT NULL
    ) AS used`);
    if (used)
      throw new Error(
        'Obligation ownership or dated collections exist. Use a forward migration.',
      );
    await runner.query(
      'ALTER TABLE payroll_deduction_payables DROP COLUMN collected_on; DROP TABLE payroll_deduction_obligation_owners;',
    );
  }
}
