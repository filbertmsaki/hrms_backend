import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSalaryApprovalSnapshots1798800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE employee_compensation_versions ADD COLUMN salary_snapshot jsonb',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE employee_compensation_versions DROP COLUMN salary_snapshot',
    );
  }
}
