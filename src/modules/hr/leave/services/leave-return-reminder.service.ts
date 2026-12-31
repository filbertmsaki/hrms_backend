import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { NotificationsService } from '../../../notifications/notifications.service';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationChannelEnum } from '../../../notifications/enums/notification-channel.enum';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { CompanyOperationsService } from '../../shared/company-operations.service';
import { potentialMissedLeaveReturnSql } from '../utils/leave-return-evidence';
import { LeaveDurationCalculatorService } from './leave-duration-calculator.service';
import { NotificationAutomationSettingsService } from '../../../notifications/automation/notification-automation-settings.service';

type Reminder = {
  id: number;
  company_id: number;
  employee_member_id: number | null;
  manager_member_id: number | null;
  kind: string;
  due: string;
  leave_no: string;
};

const LEAVE_RETURN_EVENTS: Record<string, string> = {
  upcoming_start: 'hr.leave.start_approaching',
  upcoming_end: 'hr.leave.end_approaching',
  return_due: 'hr.leave.return_expected',
  return_overdue: 'hr.leave.return_review_required',
};

@Injectable()
export class LeaveReturnReminderService {
  private readonly logger = new Logger(LeaveReturnReminderService.name);

  constructor(
    @InjectDataSource() private readonly source: DataSource,
    private readonly notifications: NotificationsService,
    private readonly operations: CompanyOperationsService,
    private readonly calculator: LeaveDurationCalculatorService,
    private readonly automation: NotificationAutomationSettingsService,
  ) {}

  @Cron('5,20,35,50 * * * *', { waitForCompletion: true })
  async run() {
    await this.operations.runDaily(
      'leave-return-reminders',
      '07:20',
      async ({ companyId, date: today }) => {
        const tomorrow = addDaysToDateOnly(today, 1);
        await this.refreshReturnDates(companyId, today);
        const rows = await this.source.query<Reminder[]>(
          `SELECT r.id, r.company_id, r.leave_no, e.company_user_id AS employee_member_id,
        m.company_user_id AS manager_member_id, events.kind, events.due::text
        FROM leave_requests r JOIN employees e ON e.company_id = r.company_id AND e.id = r.employee_id
        LEFT JOIN employees m ON m.company_id = e.company_id AND m.id = e.reports_to AND m.employment_status = 'active'
        CROSS JOIN LATERAL (VALUES ('upcoming_start', r.start_date), ('upcoming_end', r.end_date), ('return_due', r.expected_return_date), ('return_overdue', r.expected_return_date)) events(kind, due)
        WHERE r.company_id = $3 AND r.status = 'approved' AND r.actual_return_date IS NULL AND r.return_superseded_by_id IS NULL AND
        e.employment_status = 'active' AND (e.exit_date IS NULL OR e.exit_date >= $1::date) AND
        ((events.kind IN ('upcoming_start','upcoming_end') AND events.due = $2::date)
          OR (events.kind = 'return_due' AND events.due = $1::date)
          OR (events.kind = 'return_overdue' AND events.due BETWEEN $1::date - 7 AND $1::date - 1
            AND ${potentialMissedLeaveReturnSql}))`,
          [today, tomorrow, companyId],
        );
        const titles: Record<string, string> = {
          upcoming_start: 'Leave starts tomorrow',
          upcoming_end: 'Leave ends tomorrow',
          return_due: 'Return to work is due today',
          return_overdue: 'Return-to-work review requested',
        };
        let failed = false;
        for (const row of rows) {
          const event = LEAVE_RETURN_EVENTS[row.kind];
          if (await this.automation.isManaged(row.company_id, event)) continue;
          const recipients = [
            ...new Set(
              (row.kind === 'return_overdue'
                ? [row.manager_member_id]
                : [row.employee_member_id, row.manager_member_id]
              ).filter((value): value is number => value !== null),
            ),
          ];
          for (const recipient of recipients) {
            try {
              await this.notifications.createAndPush({
                company_id: row.company_id,
                receiver_company_user_id: recipient,
                title: titles[row.kind],
                message:
                  row.kind === 'return_overdue'
                    ? 'Attendance for the expected return date needs verification. Open the leave record to review.'
                    : 'Open the leave request for the recorded dates and any action you can take.',
                type: row.kind.toUpperCase(),
                category: NotificationCategoryEnum.HR,
                related_module: 'leave',
                entity_type: 'LEAVE_REQUEST',
                entity_id: row.id,
                event_key: event,
                recipient_type:
                  recipient === row.employee_member_id ? 'EMPLOYEE' : 'MANAGER',
                metadata: {
                  leave_return_kind: row.kind,
                  leave_return_due: row.due,
                },
                payload: { reference: row.leave_no, due_date: row.due },
                action_url: `${recipient === row.employee_member_id ? '/dashboard/me/leave/requests' : '/dashboard/leave-management/requests'}?highlight=${row.id}`,
                channels: [NotificationChannelEnum.IN_APP],
                dedupe_key: `leave:execution:${row.id}:${row.kind}:${row.due}:${recipient}`,
                expires_at: new Date(Date.now() + 24 * 60 * 60_000),
              });
            } catch (error) {
              failed = true;
              this.logger.warn(
                `Leave reminder delivery failed for request ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
        if (failed)
          throw new Error('One or more leave reminders could not be recorded');
      },
    );
  }

  private async refreshReturnDates(companyId: number, today: string) {
    for (let after = 0; ; ) {
      const rows = await this.source.query<
        {
          id: number;
          company_id: number;
          employee_id: number;
          end_date: string;
          expected_return_date: string | null;
        }[]
      >(
        `
        SELECT r.id, r.company_id, r.employee_id, r.end_date::text, r.expected_return_date::text
        FROM leave_requests r JOIN employees e ON e.company_id = r.company_id AND e.id = r.employee_id
        WHERE r.id > $1 AND r.company_id = $3 AND r.status = 'approved' AND r.actual_return_date IS NULL
          AND r.return_superseded_by_id IS NULL AND r.return_confirmation_reference IS NULL
          AND r.end_date BETWEEN $2::date - 30 AND $2::date + 30 AND e.employment_status = 'active'
          AND (e.exit_date IS NULL OR e.exit_date >= $2::date)
        ORDER BY r.id LIMIT 100
      `,
        [after, today, companyId],
      );
      for (const row of rows) {
        const calculated = await this.calculator.nextScheduledDay(
          row.company_id,
          row.employee_id,
          row.end_date,
        );
        if (calculated === row.expected_return_date) continue;
        await this.source.query(
          `
          WITH revised AS (
            UPDATE leave_requests SET expected_return_date = $4::date, updated_at = now(), version = version + 1
            WHERE id = $1 AND company_id = $2 AND end_date = $3::date AND status = 'approved'
              AND actual_return_date IS NULL AND return_superseded_by_id IS NULL
              AND return_confirmation_reference IS NULL AND expected_return_date IS NOT DISTINCT FROM $5::date
            RETURNING id, company_id
          )
          INSERT INTO leave_audit_logs (company_id, leave_request_id, action, entity_name, entity_id, payload)
          SELECT company_id, id, 'leave_request.return_date_recalculated', 'leave_request', id,
            json_build_object('previous_expected_date', $5::date, 'expected_date', $4::date)
          FROM revised
        `,
          [
            row.id,
            row.company_id,
            row.end_date,
            calculated,
            row.expected_return_date,
          ],
        );
      }
      if (rows.length < 100) break;
      after = rows[rows.length - 1].id;
    }
  }
}
