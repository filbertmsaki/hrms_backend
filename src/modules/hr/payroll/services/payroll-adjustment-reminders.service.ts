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
}
