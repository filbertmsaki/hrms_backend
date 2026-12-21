import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPayeEarningTreatments1799000073000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`ALTER TABLE statutory_scheme_versions
      ADD COLUMN paye_earning_treatments jsonb NOT NULL DEFAULT '[]'::jsonb`);
  }

  async down(queryRunner: QueryRunner) {
    const [{ used }] = await queryRunner.manager.query<{ used: boolean }[]>(`
      SELECT EXISTS (SELECT 1 FROM statutory_scheme_versions
        WHERE paye_earning_treatments <> '[]'::jsonb) AS used`);
    if (used)
      throw new Error(
        'PAYE earning treatments exist. Use a forward migration.',
      );
    await queryRunner.query(`ALTER TABLE statutory_scheme_versions
      DROP COLUMN paye_earning_treatments`);
  }
}
