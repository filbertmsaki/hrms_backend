import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAttendancePunchWindows1798950000005 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE shifts
      ADD COLUMN check_in_before_minutes integer CHECK (check_in_before_minutes BETWEEN 0 AND 720),
      ADD COLUMN check_in_after_minutes integer CHECK (check_in_after_minutes BETWEEN 0 AND 720),
      ADD COLUMN check_out_before_minutes integer CHECK (check_out_before_minutes BETWEEN 0 AND 720),
      ADD COLUMN check_out_after_minutes integer CHECK (check_out_after_minutes BETWEEN 0 AND 720)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE shifts DROP COLUMN check_in_before_minutes, DROP COLUMN check_in_after_minutes,
      DROP COLUMN check_out_before_minutes, DROP COLUMN check_out_after_minutes`);
  }
}
