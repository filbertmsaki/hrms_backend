import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the employer sector (PUBLIC / PRIVATE) to the company payroll
 * settings. Statutory schemes whose eligibility rules name a sector (NSSF for
 * private employers, PSSSF for public ones) are decided from it. Existing rows
 * stay null until HR sets the sector in Payroll → Setup → General.
 *
 * A varchar with a named CHECK, not a Postgres enum, so the allowed values can
 * change without enum migrations.
 */
export class AddEmployerSectorToPayrollSettings1798670000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" ADD COLUMN IF NOT EXISTS "employer_sector" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" DROP CONSTRAINT IF EXISTS "CHK_payroll_settings_employer_sector"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" ADD CONSTRAINT "CHK_payroll_settings_employer_sector" CHECK ("employer_sector" IN ('PUBLIC', 'PRIVATE'))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" DROP CONSTRAINT IF EXISTS "CHK_payroll_settings_employer_sector"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" DROP COLUMN IF EXISTS "employer_sector"`,
    );
  }
}
