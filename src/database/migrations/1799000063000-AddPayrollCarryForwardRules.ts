import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPayrollCarryForwardRules1799000063000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payroll_settings ADD COLUMN carry_forward_rules jsonb NOT NULL
        DEFAULT '{"priority":["STAFF_FINANCE"],"protected_net":"0.00"}';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE payroll_settings DROP COLUMN carry_forward_rules',
    );
  }
}
