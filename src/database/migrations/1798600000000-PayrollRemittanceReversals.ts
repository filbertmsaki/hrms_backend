import { MigrationInterface, QueryRunner } from 'typeorm';

export class PayrollRemittanceReversals1798600000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE payroll_statutory_remittances
      ADD COLUMN reversed_at timestamptz,
      ADD COLUMN reversed_by integer,
      ADD COLUMN reversal_reason varchar(1000),
      ADD COLUMN replaces_remittance_id integer UNIQUE REFERENCES payroll_statutory_remittances(id),
      ADD CONSTRAINT ck_remittance_reversal CHECK (
        (reversed_at IS NULL AND reversed_by IS NULL AND reversal_reason IS NULL)
        OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND nullif(btrim(reversal_reason), '') IS NOT NULL)
      )`);
    // The original baseline used an automatically shortened constraint name.
    const [original] = (await runner.query(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'payroll_statutory_remittances'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (company_id, payroll_run_id, component_code, reference)'
    `)) as { conname: string }[];
    if (!original)
      throw new Error('Expected the original remittance reference constraint.');
    await runner.query(
      `ALTER TABLE payroll_statutory_remittances DROP CONSTRAINT "${original.conname.replace(/"/g, '""')}"`,
    );
    await runner.query(`CREATE UNIQUE INDEX uq_active_remittance_reference ON payroll_statutory_remittances
      (company_id, payroll_run_id, component_code, reference) WHERE reversed_at IS NULL`);
  }

  async down(runner: QueryRunner) {
    const [row] = (await runner.query(`SELECT EXISTS (
      SELECT 1 FROM payroll_statutory_remittances WHERE reversed_at IS NOT NULL
    ) AS has_history`)) as { has_history: boolean }[];
    if (row.has_history)
      throw new Error(
        'Reversal history exists. Use a forward migration to preserve the ledger.',
      );
    await runner.query('DROP INDEX uq_active_remittance_reference');
    await runner.query(`ALTER TABLE payroll_statutory_remittances
      ADD UNIQUE (company_id, payroll_run_id, component_code, reference),
      DROP CONSTRAINT ck_remittance_reversal,
      DROP COLUMN replaces_remittance_id,
      DROP COLUMN reversal_reason,
      DROP COLUMN reversed_by,
      DROP COLUMN reversed_at`);
  }
}
