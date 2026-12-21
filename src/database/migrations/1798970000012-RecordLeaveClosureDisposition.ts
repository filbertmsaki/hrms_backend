import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordLeaveClosureDisposition1798970000012 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      `ALTER TABLE leave_requests ADD COLUMN closure_disposition text CHECK (closure_disposition IN ('withdrawn','expired','cancelled'))`,
    );
  }

  async down(runner: QueryRunner) {
    await runner.query(
      'ALTER TABLE leave_requests DROP COLUMN closure_disposition',
    );
  }
}
