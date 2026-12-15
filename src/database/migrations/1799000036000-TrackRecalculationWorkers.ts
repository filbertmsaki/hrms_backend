import { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackRecalculationWorkers1799000036000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_recalculation_jobs ADD COLUMN lock_managed boolean NOT NULL DEFAULT false;
      CREATE INDEX attendance_recalculation_retry_candidates ON attendance_recalculation_jobs (status, updated_at, id)
      WHERE status = 'PROCESSING' OR (status = 'FAILED' AND attempts < 5);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX attendance_recalculation_retry_candidates;
      ALTER TABLE attendance_recalculation_jobs DROP COLUMN lock_managed;
    `);
  }
}
