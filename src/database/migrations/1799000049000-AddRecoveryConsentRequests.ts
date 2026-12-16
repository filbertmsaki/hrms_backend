import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRecoveryConsentRequests1799000049000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(
      'ALTER TABLE payroll_employee_deductions ADD COLUMN consent_requested_on date',
    );
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = await queryRunner.manager.query<
      { present: boolean }[]
    >(`
      SELECT EXISTS (SELECT 1 FROM payroll_employee_deductions WHERE consent_requested_on IS NOT NULL) AS present
    `);
    if (present)
      throw new Error(
        'Preserve recovery consent request history before reverting.',
      );
    await queryRunner.query(
      'ALTER TABLE payroll_employee_deductions DROP COLUMN consent_requested_on',
    );
  }
}
