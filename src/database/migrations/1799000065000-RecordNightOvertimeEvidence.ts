import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordNightOvertimeEvidence1799000065000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE payroll_overtime_requests ADD COLUMN approved_night_minutes integer
      CHECK (approved_night_minutes BETWEEN 0 AND requested_minutes)`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [{ used }]: { used: boolean }[] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM payroll_overtime_requests WHERE approved_night_minutes IS NOT NULL) AS used',
    )) as { used: boolean }[];
    if (used)
      throw new Error(
        'Approved night overtime evidence exists. Use a forward migration.',
      );
    await runner.query(
      'ALTER TABLE payroll_overtime_requests DROP COLUMN approved_night_minutes',
    );
  }
}
