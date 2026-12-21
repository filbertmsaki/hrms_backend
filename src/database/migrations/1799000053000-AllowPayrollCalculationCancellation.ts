import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AllowPayrollCalculationCancellation1799000053000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE payroll_runs DROP CONSTRAINT payroll_runs_status_check;
      ALTER TABLE payroll_runs ADD CONSTRAINT payroll_runs_status_check
        CHECK (status IN ('CALCULATED','APPROVED','LOCKED','CANCELLED'));
    `);
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = await queryRunner.manager.query<
      { present: boolean }[]
    >(`
      SELECT EXISTS (SELECT 1 FROM payroll_runs WHERE status = 'CANCELLED') AS present
    `);
    if (present)
      throw new Error(
        'Preserve cancelled payroll calculations before reverting.',
      );
    await queryRunner.query(`
      ALTER TABLE payroll_runs DROP CONSTRAINT payroll_runs_status_check;
      ALTER TABLE payroll_runs ADD CONSTRAINT payroll_runs_status_check
        CHECK (status IN ('CALCULATED','APPROVED','LOCKED'));
    `);
  }
}
