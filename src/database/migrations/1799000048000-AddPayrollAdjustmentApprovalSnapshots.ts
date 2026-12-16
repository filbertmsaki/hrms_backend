import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPayrollAdjustmentApprovalSnapshots1799000048000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE payroll_arrears ADD COLUMN approval_levels jsonb NOT NULL DEFAULT '[]';
      ALTER TABLE payroll_employee_deductions ADD COLUMN approval_levels jsonb NOT NULL DEFAULT '[]';
    `);
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = await queryRunner.manager.query<
      { present: boolean }[]
    >(`
      SELECT EXISTS (SELECT 1 FROM payroll_arrears WHERE approval_levels <> '[]'::jsonb)
          OR EXISTS (SELECT 1 FROM payroll_employee_deductions WHERE approval_levels <> '[]'::jsonb) AS present
    `);
    if (present)
      throw new Error(
        'Preserve adjustment approval decisions before reverting.',
      );
    await queryRunner.query(`
      ALTER TABLE payroll_arrears DROP COLUMN approval_levels;
      ALTER TABLE payroll_employee_deductions DROP COLUMN approval_levels;
    `);
  }
}
