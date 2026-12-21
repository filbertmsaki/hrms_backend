import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { NotificationChannelEnum } from '../../../notifications/enums/notification-channel.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import { payrollBusinessDate } from './payroll-setup.helpers';

export const payrollAdjustmentChannels = [
  NotificationChannelEnum.IN_APP,
  NotificationChannelEnum.EMAIL,
  NotificationChannelEnum.SMS,
];

@Injectable()
export class PayrollAdjustmentRemindersService {
  private readonly logger = new Logger(PayrollAdjustmentRemindersService.name);

  constructor(
    private readonly db: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron('45 8 * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    name: 'payroll-payment-batch-reminders',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async remindPaymentBatches() {
    const rows = await this.db.query<
      {
        id: number;
        company_id: number;
        period_id: number;
        reference: string;
        recipient: number;
        key: string;
        stage: 'EXCEPTION' | 'OVERDUE';
      }[]
    >(
      `
      WITH pending AS (
        SELECT b.id,b.company_id,b.period_id,b.reference,u.id AS recipient,
          CASE WHEN issue.event_id IS NOT NULL THEN 'EXCEPTION' ELSE 'OVERDUE' END AS stage,
          concat_ws(':','payroll-payment-batch',b.id,COALESCE(issue.event_id::text,b.value_date::text)) AS key
        FROM payroll_payment_batches b
        JOIN companies c ON c.id=b.company_id AND c.status='active'
        JOIN company_users u ON u.company_id=b.company_id AND u.status='active'
          AND u.id IN (b.prepared_by,b.approved_by,b.released_by)
        LEFT JOIN LATERAL (
          SELECT max(e.id) AS event_id FROM payroll_payment_batch_lines l
          JOIN payroll_payment_batch_events e ON (e.company_id,e.line_id)=(l.company_id,l.id)
          WHERE (l.company_id,l.batch_id)=(b.company_id,b.id) AND l.state IN ('REJECTED','RETURNED')
            AND e.kind IN ('REJECTED','RETURNED')
            AND NOT EXISTS(SELECT 1 FROM payroll_payment_batch_lines r
              WHERE (r.company_id,r.retry_of)=(l.company_id,l.id) AND r.state NOT IN ('CANCELLED','REJECTED','RETURNED'))
        ) issue ON true
        WHERE b.status<>'CANCELLED' AND (issue.event_id IS NOT NULL OR (b.value_date<$1::date AND
          EXISTS(SELECT 1 FROM payroll_payment_batch_lines l WHERE (l.company_id,l.batch_id)=(b.company_id,b.id)
            AND l.state IN ('RESERVED','PENDING','PARTIAL'))))
      )
      SELECT p.* FROM pending p WHERE NOT EXISTS(SELECT 1 FROM notifications n
        WHERE (n.company_id,n.receiver_company_user_id,n.dedupe_key)=(p.company_id,p.recipient,p.key))
      ORDER BY p.id LIMIT 500
    `,
      [payrollBusinessDate()],
    );
    for (const row of rows) {
      try {
        await this.notifications.createAndPush({
          company_id: row.company_id,
          receiver_company_user_id: row.recipient,
          title:
            row.stage === 'EXCEPTION'
              ? 'Salary payment needs follow-up'
              : 'Salary payment batch overdue',
          message:
            'Review payment batch ' + row.reference + ' and its bank outcomes.',
          related_module: 'PAYROLL',
          entity_type: 'PAYROLL_PAYMENT_BATCH',
          entity_id: row.id,
          action_url:
            '/dashboard/payroll/activation?tab=periods&period=' + row.period_id,
          dedupe_key: row.key,
          event_key: 'payroll.payment_batch.follow_up',
          channels: [NotificationChannelEnum.IN_APP],
        });
      } catch {
        this.logger.warn(
          'Could not deliver a reminder for payment batch ' + row.id + '.',
        );
      }
    }
  }

  @Cron('35 8 * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    name: 'payroll-wage-hold-reminders',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async remindWageHolds() {
    const due = await this.db.query<
      {
        id: number;
        company_id: number;
        period_id: number;
        recipient: number;
        reference: string;
        due_on: string;
        stage: string;
        key: string;
      }[]
    >(
      `
      WITH reminders AS (
        SELECT a.id,a.company_id,a.period_id,a.reference,m.id AS recipient,stage.name AS stage,
          stage.due_on::text,
          concat_ws(':','wage-hold',a.id,stage.name,stage.due_on,
            CASE WHEN stage.due_on<$1::date THEN 'OVERDUE' ELSE 'DUE' END) AS key
        FROM payroll_wage_adjustments a
        JOIN companies c ON c.id=a.company_id AND c.status='active'
        JOIN company_users m ON m.company_id=a.company_id AND m.status='active'
          AND m.id IN (a.requested_by,a.decided_by)
        CROSS JOIN LATERAL (VALUES ('review',CASE WHEN a.reviewed_on IS NULL THEN a.review_on END),
          ('release',a.release_due_on)) stage(name,due_on)
        WHERE a.source_hold_id IS NULL AND a.status<>'CANCELLED'
          AND stage.due_on <= $1::date+1
          AND (a.posted_amount IS NULL OR a.posted_amount>COALESCE((SELECT SUM(r.paid_amount)
            FROM payroll_wage_adjustments r WHERE (r.company_id,r.source_hold_id)=(a.company_id,a.id)),0))
        UNION ALL
        SELECT a.id,a.company_id,a.period_id,a.reference,m.id,'failed',r.paid_on::text,
          concat_ws(':','wage-release-failed',r.id)
        FROM payroll_wage_release_receipts r
        JOIN payroll_wage_adjustments a ON (a.company_id,a.id)=(r.company_id,r.release_id)
        JOIN companies c ON c.id=a.company_id AND c.status='active'
        JOIN company_users m ON m.company_id=a.company_id AND m.status='active'
          AND m.id IN (a.requested_by,a.decided_by)
        WHERE r.failed AND a.paid_amount<a.posted_amount
      )
      SELECT r.* FROM reminders r WHERE NOT EXISTS (SELECT 1 FROM notifications n
        WHERE (n.company_id,n.receiver_company_user_id,n.dedupe_key)=(r.company_id,r.recipient,r.key))
      ORDER BY r.due_on,r.id LIMIT 500
    `,
      [payrollBusinessDate()],
    );
    for (const item of due) {
      try {
        await this.notifications.createAndPush({
          company_id: item.company_id,
          receiver_company_user_id: item.recipient,
          title:
            item.stage === 'failed'
              ? 'Salary release payment failed'
              : item.key.endsWith(':OVERDUE')
                ? 'Salary hold overdue'
                : 'Salary hold deadline',
          message:
            item.stage === 'failed'
              ? `Review the failed payment for salary release ${item.reference}.`
              : `Salary hold ${item.reference} has a ${item.stage} deadline on ${item.due_on}.`,
          related_module: 'PAYROLL',
          entity_type: 'PAYROLL_WAGE_ADJUSTMENT',
          entity_id: item.id,
          action_url: '/dashboard/payroll/activation',
          dedupe_key: item.key,
          event_key: 'payroll.wage_hold.deadline',
          channels: [NotificationChannelEnum.IN_APP],
        });
      } catch {
        this.logger.warn(
          `Could not deliver a deadline reminder for wage hold ${item.id}.`,
        );
      }
    }
  }

  @Cron('15 8 * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    name: 'payroll-recovery-reminders',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async remindUpcomingRecoveries() {
    const due = await this.db.query<
      { id: number; company_id: number; recipient: number; key: string }[]
    >(
      `SELECT d.id,d.company_id,member.id AS recipient,
         concat('employee-deduction:',d.id,':upcoming:',p.id,':',COALESCE(revision.id,0)) AS key
       FROM payroll_employee_deductions d
       JOIN payroll_deduction_categories c ON (c.company_id,c.id) = (d.company_id,d.category_id)
       JOIN companies company ON company.id = d.company_id AND company.status = 'active'
       JOIN employees e ON (e.company_id,e.id) = (d.company_id,d.employee_id)
       JOIN company_users member ON (member.company_id,member.id) = (e.company_id,e.company_user_id) AND member.status = 'active'
       JOIN payroll_periods initial ON (initial.company_id,initial.id) = (d.company_id,d.initial_period_id)
       JOIN payroll_periods p ON (p.company_id,p.calendar_id) = (initial.company_id,initial.calendar_id)
         AND p.sequence >= initial.sequence
       LEFT JOIN payroll_recovery_balances balance ON (balance.company_id,balance.deduction_id) = (d.company_id,d.id)
       LEFT JOIN LATERAL (
         SELECT id FROM payroll_recovery_schedules s WHERE (s.company_id,s.deduction_id) = (d.company_id,d.id)
         ORDER BY id DESC LIMIT 1
       ) revision ON true
       LEFT JOIN payroll_recovery_schedule_items item
         ON (item.company_id,item.schedule_id,item.period_id) = (d.company_id,revision.id,p.id)
       WHERE d.status = 'APPROVED' AND c.status = 'APPROVED' AND d.amount > COALESCE(balance.allocated,0)
         AND p.status IN ('SCHEDULED','OPEN','PROCESSING') AND p.payment_date BETWEEN $1::date AND $1::date + 3
         AND p.end_date >= c.effective_from AND (c.effective_to IS NULL OR p.end_date <= c.effective_to)
         AND (item.period_id IS NOT NULL OR (revision.id IS NULL AND (initial.id = p.id OR d.installment_amount IS NOT NULL OR c.carry_forward)))
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE (n.company_id,n.receiver_company_user_id) = (d.company_id,member.id)
           AND n.dedupe_key = concat('employee-deduction:',d.id,':upcoming:',p.id,':',COALESCE(revision.id,0)))
       ORDER BY p.payment_date,d.id LIMIT 500`,
      [payrollBusinessDate()],
    );
    for (const reminder of due) {
      try {
        await this.notifications.createAndPush({
          company_id: reminder.company_id,
          receiver_company_user_id: reminder.recipient,
          title: 'Upcoming payroll recovery',
          message:
            'An approved recovery installment is scheduled. Review your balance and schedule in My Finance.',
          related_module: 'PAYROLL',
          entity_type: 'EMPLOYEE_DEDUCTION',
          entity_id: reminder.id,
          action_url: '/dashboard/me/finance/deductions',
          dedupe_key: reminder.key,
          event_key: 'payroll.recovery.upcoming',
          channels: payrollAdjustmentChannels,
        });
      } catch {
        this.logger.warn(
          `Could not deliver recovery reminder for case ${reminder.id}.`,
        );
      }
    }
  }

  @Cron('25 8 * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    name: 'payroll-final-settlement-reminders',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async remindFinalSettlements() {
    const due = await this.db.query<
      {
        id: number;
        company_id: number;
        recipient: number;
        key: string;
        reference: string;
        deadline: string;
        overdue: boolean;
      }[]
    >(
      `
      WITH reminders AS (
        SELECT DISTINCT s.id,s.company_id,m.id AS recipient,s.reference,s.due_date::text AS deadline,
          s.due_date<$1::date AS overdue,
          concat_ws(':','final-settlement',s.id,s.due_date,
            CASE WHEN s.due_date<$1::date THEN 'overdue' ELSE 'due' END) AS key
        FROM payroll_exit_settlements s
        JOIN payroll_exit_settlement_policies p ON (p.company_id,p.id)=(s.company_id,s.policy_id)
        JOIN companies c ON c.id=s.company_id AND c.status='active'
        JOIN company_users m ON m.company_id=s.company_id AND m.status='active' AND m.id IN (s.prepared_by,s.approved_by)
        WHERE s.status IN ('DRAFT','SUBMITTED','APPROVED','IN_PAYMENT')
          AND p.rules->>'payment_reminder_days' IS NOT NULL
          AND s.due_date <= $1::date + (p.rules->>'payment_reminder_days')::int
      )
      SELECT r.* FROM reminders r WHERE NOT EXISTS (SELECT 1 FROM notifications n
        WHERE (n.company_id,n.receiver_company_user_id,n.dedupe_key)=(r.company_id,r.recipient,r.key))
      ORDER BY r.deadline,r.id LIMIT 500`,
      [payrollBusinessDate()],
    );
    for (const item of due) {
      try {
        await this.notifications.createAndPush({
          company_id: item.company_id,
          receiver_company_user_id: item.recipient,
          title: item.overdue
            ? 'Final settlement overdue'
            : 'Final settlement payment due',
          message: `Review settlement ${item.reference}, due on ${item.deadline}.`,
          related_module: 'PAYROLL',
          entity_type: 'PAYROLL_EXIT_SETTLEMENT',
          entity_id: item.id,
          action_url: '/dashboard/payroll/final-settlements',
          dedupe_key: item.key,
          event_key: 'payroll.final_settlement.due',
          channels: [NotificationChannelEnum.IN_APP],
        });
      } catch {
        this.logger.warn(
          `Could not deliver a payment reminder for final settlement ${item.id}.`,
        );
      }
    }
  }
}
