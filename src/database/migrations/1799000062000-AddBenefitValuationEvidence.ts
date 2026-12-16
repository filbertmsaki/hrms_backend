import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBenefitValuationEvidence1799000062000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE employee_payroll_component_changes
      ADD COLUMN valuation_evidence jsonb CHECK (valuation_evidence IS NULL OR jsonb_typeof(valuation_evidence) = 'object'),
      DROP CONSTRAINT employee_payroll_component_changes_amount_check,
      ADD CONSTRAINT employee_payroll_component_changes_amount_check
        CHECK (amount > 0 OR (amount = 0 AND valuation_evidence IS NOT NULL))`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [{ used }] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM employee_payroll_component_changes WHERE valuation_evidence IS NOT NULL) AS used',
    )) as { used: boolean }[];
    if (used)
      throw new Error(
        'Approved benefit evidence must be preserved. Use a forward migration.',
      );
    await runner.query(`ALTER TABLE employee_payroll_component_changes
      DROP CONSTRAINT employee_payroll_component_changes_amount_check,
      DROP COLUMN valuation_evidence,
      ADD CONSTRAINT employee_payroll_component_changes_amount_check CHECK (amount > 0)`);
  }
}
