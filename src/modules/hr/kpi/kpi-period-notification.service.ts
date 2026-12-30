import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Not, Repository } from 'typeorm';
import { Employee } from '../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { NotificationChannelEnum } from '../../notifications/enums/notification-channel.enum';
import { NotificationTypeEnum } from '../../notifications/enums/notification-type.enum';
import { NotificationPreferencesService } from '../../notifications/notification-preferences.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { KpiPeriod } from './kpi.entities';

type PeriodBroadcastResult = {
  selected: number;
  accepted: number;
  skipped: number;
  failed: number;
};

/** A period announcement is informational; it does not assign a KPI or open an evaluation. */
@Injectable()
export class KpiPeriodNotificationService {
  private readonly logger = new Logger(KpiPeriodNotificationService.name);
  private readonly batchSize = 200;

  constructor(
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly notifications: NotificationsService,
    private readonly preferences: NotificationPreferencesService,
  ) {}

  async broadcast(period: KpiPeriod): Promise<void> {
    await this.broadcastWithStatus(period);
  }

  async broadcastWithStatus(period: KpiPeriod): Promise<PeriodBroadcastResult> {
    const result = { selected: 0, accepted: 0, skipped: 0, failed: 0 };
    let afterId = 0;
    while (true) {
      let batch: Employee[];
      try {
        batch = await this.employees.find({
          where: {
            id: MoreThan(afterId),
            company_id: period.companyId,
            employment_status: In([
              EmploymentStatusEnum.ACTIVE,
              EmploymentStatusEnum.ONBOARDING,
            ]),
            company_user: {
              status: 'active',
              company_id: period.companyId,
              user_id: Not(period.createdBy),
            },
          },
          select: { id: true, company_user_id: true },
          order: { id: 'ASC' },
          take: this.batchSize,
        });
      } catch (error) {
        this.logger.error(
          `Period ${period.id} recipient lookup failed: ${(error as Error).message}`,
        );
        result.failed += 1;
        return result;
      }
      if (!batch.length) return result;
      result.selected += batch.length;

      for (let offset = 0; offset < batch.length; offset += 20) {
        const outcomes = await Promise.all(
          batch
            .slice(offset, offset + 20)
            .map((employee) => this.notifyEmployee(period, employee)),
        );
        for (const outcome of outcomes) result[outcome] += 1;
      }
      afterId = batch[batch.length - 1].id;
      if (batch.length < this.batchSize) return result;
    }
  }

  private async notifyEmployee(
    period: KpiPeriod,
    employee: Employee,
  ): Promise<'accepted' | 'skipped' | 'failed'> {
    if (!employee.company_user_id) return 'skipped';
    try {
      const selected = await this.preferences.findMine(
        employee.company_user_id,
      );
      const periodPreferences = selected.filter(
        (preference) =>
          preference.notificationType ===
          NotificationTypeEnum.KPI_PERIOD_CREATED,
      );
      const channels = periodPreferences.length
        ? periodPreferences
            .filter((preference) => preference.isEnabled)
            .map((preference) => preference.channel)
        : [NotificationChannelEnum.IN_APP];
      if (!channels.length) return 'skipped';
      const created = await this.notifications.createAndPush({
        company_id: period.companyId,
        receiver_company_user_id: employee.company_user_id,
        type: NotificationTypeEnum.KPI_PERIOD_CREATED,
        category: NotificationCategoryEnum.HR,
        title: 'New KPI reporting period',
        message: `${period.label} (${period.startDate} to ${period.endDate}) is available. Check My KPIs for any assignments.`,
        related_module: 'kpi',
        entity_type: 'kpi_period',
        entity_id: period.id,
        action_url: '/dashboard/me/kpi',
        event_key: 'kpi.period.created',
        dedupe_key: `kpi:period:created:${period.id}:${employee.company_user_id}`,
        channels,
      });
      return created ? 'accepted' : 'skipped';
    } catch (error) {
      // The period has already committed. Keep it usable and retain a
      // recipient identifier for operational retry without logging PII.
      this.logger.error(
        `Period ${period.id} notification failed for membership ${employee.company_user_id}: ${(error as Error).message}`,
      );
      return 'failed';
    }
  }
}
