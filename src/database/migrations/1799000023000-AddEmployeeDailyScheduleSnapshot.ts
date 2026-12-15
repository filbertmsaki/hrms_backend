import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmployeeDailyScheduleSnapshot1799000023000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_daily_summaries
        ADD COLUMN schedule_snapshot jsonb,
        ADD CONSTRAINT attendance_daily_summary_schedule_snapshot_object
          CHECK (jsonb_typeof(schedule_snapshot) = 'object');
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_daily_summaries DROP COLUMN schedule_snapshot;
    `);
  }
}
