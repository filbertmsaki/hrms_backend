import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordHistoricalPayeCalculations1799000075000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`ALTER TABLE payroll_statutory_corrections
      ADD COLUMN paye_calculation jsonb`);
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = await queryRunner.manager.query<
      { present: boolean }[]
    >(`
      SELECT EXISTS (SELECT 1 FROM payroll_statutory_corrections
        WHERE paye_calculation IS NOT NULL) AS present`);
    if (present)
      throw new Error(
        'Preserve historical PAYE calculation evidence before reverting.',
      );
    await queryRunner.query(`ALTER TABLE payroll_statutory_corrections
      DROP COLUMN paye_calculation`);
  }
}
