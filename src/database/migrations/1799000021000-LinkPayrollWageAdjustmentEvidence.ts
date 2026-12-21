import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkPayrollWageAdjustmentEvidence1799000021000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(
      `ALTER TABLE payroll_wage_adjustments ADD COLUMN evidence_id integer REFERENCES documents(id)`,
    );
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = (await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM payroll_wage_adjustments WHERE evidence_id IS NOT NULL) AS present',
    )) as { present: boolean }[];
    if (present)
      throw new Error(
        'Preserve wage adjustment evidence before removing its document links.',
      );
    await queryRunner.query(
      'ALTER TABLE payroll_wage_adjustments DROP COLUMN evidence_id',
    );
  }
}
