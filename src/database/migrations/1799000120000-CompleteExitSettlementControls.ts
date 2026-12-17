import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CompleteExitSettlementControls1799000120000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      DO $$ DECLARE previous_name text;
      BEGIN
        SELECT conname INTO STRICT previous_name FROM pg_constraint
        WHERE conrelid='payroll_exit_settlement_policies'::regclass
          AND pg_get_constraintdef(oid)='UNIQUE (company_id, effective_from)';
        EXECUTE format('ALTER TABLE payroll_exit_settlement_policies DROP CONSTRAINT %I', previous_name);
      END $$;
      CREATE UNIQUE INDEX payroll_exit_policy_jurisdiction_start
        ON payroll_exit_settlement_policies (company_id, (COALESCE(rules->>'jurisdiction_code','TZ_MAINLAND')), effective_from);
      ALTER TABLE offboarding_retirement_policies ADD COLUMN early_age_years smallint
        CHECK (early_age_years BETWEEN 1 AND 119 AND early_age_years < normal_age_years);
      ALTER TABLE payroll_exit_settlement_payments ADD COLUMN payee_authority_reference varchar(160);
    `);
  }

  async down(runner: QueryRunner) {
    const [{ used }] = await runner.manager.query<{ used: boolean }[]>(`
      SELECT EXISTS (SELECT 1 FROM offboarding_retirement_policies WHERE early_age_years IS NOT NULL)
        OR EXISTS (SELECT 1 FROM payroll_exit_settlement_payments WHERE payee_authority_reference IS NOT NULL)
        OR EXISTS (SELECT 1 FROM payroll_exit_settlement_policies GROUP BY company_id,effective_from HAVING count(*)>1) AS used
    `);
    if (used)
      throw new Error(
        'Preserve dated exit policies, retirement eligibility and payee evidence.',
      );
    await runner.query(`
      DROP INDEX payroll_exit_policy_jurisdiction_start;
      ALTER TABLE payroll_exit_settlement_policies ADD UNIQUE (company_id,effective_from);
      ALTER TABLE offboarding_retirement_policies DROP COLUMN early_age_years;
      ALTER TABLE payroll_exit_settlement_payments DROP COLUMN payee_authority_reference;
    `);
  }
}
