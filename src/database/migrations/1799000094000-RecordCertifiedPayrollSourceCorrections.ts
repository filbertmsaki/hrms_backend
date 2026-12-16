import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordCertifiedPayrollSourceCorrections1799000094000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_earning_source_corrections
        ALTER COLUMN evidence_id DROP NOT NULL,
        ADD COLUMN certified_source jsonb,
        ADD CONSTRAINT payroll_source_correction_evidence_required
          CHECK (evidence_id IS NOT NULL OR certified_source IS NOT NULL);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [usage] = (await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM payroll_earning_source_corrections WHERE certified_source IS NOT NULL) AS used',
    )) as { used: boolean }[];
    if (usage.used)
      throw new Error('Certified payroll source records must be retained.');
    await queryRunner.query(`
      ALTER TABLE payroll_earning_source_corrections
        DROP CONSTRAINT payroll_source_correction_evidence_required,
        DROP COLUMN certified_source,
        ALTER COLUMN evidence_id SET NOT NULL;
    `);
  }
}
