import { MigrationInterface, QueryRunner } from 'typeorm';

const notifications = [
  [
    'attendance.check_in_confirmed',
    'GENERAL',
    'Attendance check-in recorded',
    'Your check-in for {{attendance_date}} was recorded.',
    'attendance_date',
  ],
  [
    'attendance.check_out_confirmed',
    'GENERAL',
    'Attendance check-out recorded',
    'Your check-out for {{attendance_date}} was recorded.',
    'attendance_date',
  ],
  [
    'attendance.missing_check_in',
    'ATTENDANCE_MISSING',
    'Attendance check-in missing',
    'Review the missing check-in for {{attendance_date}}.',
    'attendance_date',
  ],
  [
    'attendance.missing_check_out',
    'ATTENDANCE_MISSING',
    'Attendance check-out missing',
    'Review the missing check-out for {{attendance_date}}.',
    'attendance_date',
  ],
  [
    'attendance.saturday_rotation_published',
    'GENERAL',
    'Saturday rotation published',
    'Your Saturday off is scheduled for {{schedule_date}}.',
    'schedule_date',
  ],
  [
    'attendance.schedule_change_decided',
    'GENERAL',
    'Schedule request decision',
    'Your schedule request for {{schedule_date}} was {{decision}}.',
    'schedule_date',
  ],
] as const;

export class EnableAttendanceReportFormatsAndAlerts1798950000006 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE report_definitions
      SET supported_formats = array_append(supported_formats, 'PDF'::report_output_format_enum)
      WHERE report_code IN ('MORNING_ATTENDANCE','END_OF_DAY_ATTENDANCE')
        AND NOT ('PDF'::report_output_format_enum = ANY(supported_formats))`);

    for (const [code, type, title, message, dateKey] of notifications) {
      const variables =
        code === 'attendance.schedule_change_decided'
          ? [dateKey, 'decision']
          : [dateKey];
      await queryRunner.query(
        `INSERT INTO notification_templates
        (template_code, title, email_subject, system_message, email_body, mobile_message, available_variables)
        VALUES ($1, $2, $2, $3, $3, $3, $4::jsonb) ON CONFLICT DO NOTHING`,
        [code, title, message, JSON.stringify(variables)],
      );
      await queryRunner.query(
        `INSERT INTO notification_rules
        (notification_type, trigger_event, related_module, recipient_type, channels, metadata)
        VALUES ($1, $2::text, 'attendance', 'EMPLOYEE', '["IN_APP"]'::jsonb, jsonb_build_object('template_code', $2::text))
        ON CONFLICT DO NOTHING`,
        [type, code],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const codes = notifications.map(([code]) => code);
    await queryRunner.query(
      `DELETE FROM notification_rules WHERE company_id IS NULL AND trigger_event = ANY($1)`,
      [codes],
    );
    await queryRunner.query(
      `DELETE FROM notification_templates WHERE company_id IS NULL AND template_code = ANY($1)`,
      [codes],
    );
    await queryRunner.query(`UPDATE report_definitions SET supported_formats = array_remove(supported_formats, 'PDF'::report_output_format_enum)
      WHERE report_code IN ('MORNING_ATTENDANCE','END_OF_DAY_ATTENDANCE')`);
  }
}
