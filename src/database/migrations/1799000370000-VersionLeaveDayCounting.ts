import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VersionLeaveDayCounting1799000370000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE leave_policies
        ADD COLUMN day_counting_method varchar(20),
        ADD CONSTRAINT "CHK_leave_policy_day_counting_method"
          CHECK (day_counting_method IN ('calendar_days', 'working_days'))
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_leave_request_policy_usage"
        ON leave_requests (company_id, (calculation_snapshot->>'policy_id'))
        WHERE status = 'approved'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX "IDX_leave_request_policy_usage"');
    await queryRunner.query(
      'ALTER TABLE leave_policies DROP COLUMN day_counting_method',
    );
  }
}
