import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payroll General Settings → "Allow self-approval": when on, the preparer or
 * submitter of a payroll record may approve it. Off for every company.
 */
export class AddSelfApprovalToPayrollSettings1798780000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" ADD "allow_self_approval" boolean NOT NULL DEFAULT false`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_settings" DROP COLUMN "allow_self_approval"`,
    );
  }
}
