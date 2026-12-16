import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets a shift or work schedule leave an attendance rule empty, so the company
 * policy applies. Values already stored stay exactly as they are and keep
 * overriding the policy.
 */
export class AllowPolicyDefaultsOnShiftsAndTimetables1799000090000 implements MigrationInterface {
  private readonly rules = [
    ['shifts', 'grace_in_minutes', 'grace_period_minutes', '0'],
    ['shifts', 'late_after_minutes', 'late_after_minutes', '0'],
    ['shifts', 'half_day_after_minutes', 'half_day_after_minutes', '0'],
    ['shifts', 'absent_after_minutes', 'absent_after_minutes', '0'],
    ['shifts', 'allow_overtime', null, 'false'],
    ['shifts', 'max_overtime_minutes', 'max_overtime_minutes_per_day', '0'],
    [
      'shifts',
      'overtime_start_after_minutes',
      'overtime_start_after_minutes',
      '0',
    ],
    ['shifts', 'allow_early_checkin', 'allow_early_checkin', 'true'],
    ['shifts', 'allow_late_checkout', 'allow_late_checkout', 'true'],
    ['shifts', 'auto_mark_absent', 'auto_absent_if_no_checkin', 'true'],
    ['timetables', 'late_after_minutes', 'late_after_minutes', '0'],
    ['timetables', 'half_day_after_minutes', 'half_day_after_minutes', '0'],
    ['timetables', 'absent_after_minutes', 'absent_after_minutes', '0'],
    ['timetables', 'allow_early_checkin', 'allow_early_checkin', 'true'],
    ['timetables', 'allow_late_checkout', 'allow_late_checkout', 'true'],
    [
      'timetables',
      'auto_absent_if_no_checkin',
      'auto_absent_if_no_checkin',
      'true',
    ],
    ['timetables', 'max_overtime_minutes', 'max_overtime_minutes_per_day', '0'],
  ] as const;

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of this.rules) {
      await queryRunner.query(
        `ALTER TABLE ${table} ALTER COLUMN ${column} DROP NOT NULL, ALTER COLUMN ${column} DROP DEFAULT`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column, policyColumn, fallback] of this.rules) {
      const policyValue = policyColumn
        ? `(SELECT p.${policyColumn} FROM attendance_policies p WHERE p.company_id=r.company_id AND p.is_active ORDER BY p.id LIMIT 1),`
        : '';
      await queryRunner.query(
        `UPDATE ${table} r SET ${column}=COALESCE(${policyValue}${fallback}) WHERE r.${column} IS NULL`,
      );
      await queryRunner.query(
        `ALTER TABLE ${table} ALTER COLUMN ${column} SET DEFAULT ${fallback}, ALTER COLUMN ${column} SET NOT NULL`,
      );
    }
  }
}
