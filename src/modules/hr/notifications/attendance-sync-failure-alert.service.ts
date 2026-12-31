import { permissionNotBlockedSql } from '../../../common/utils/permission.util';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { HikvisionSyncLog } from '../../access-control/hikvision-sync-logs/entity/hikvision-sync-log.entity';
import { HikvisionSyncLogDirectionEnum } from '../../access-control/hikvision-sync-logs/enum/hikvision-sync-log-direction.enum';
import { HikvisionSyncLogStatusEnum } from '../../access-control/hikvision-sync-logs/enum/hikvision-sync-log-status.enum';
import { HikvisionSyncLogTypeEnum } from '../../access-control/hikvision-sync-logs/enum/hikvision-sync-log-type.enum';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { NotificationChannelEnum } from '../../notifications/enums/notification-channel.enum';
import { NotificationPriorityEnum } from '../../notifications/enums/notification-priority.enum';
import { NotificationTypeEnum } from '../../notifications/enums/notification-type.enum';
import { NotificationsService } from '../../notifications/notifications.service';
import { activeRoleAssignmentSql } from '../../../common/utils/access-grants.util';

@Injectable()
export class AttendanceSyncFailureAlertService {
  private readonly logger = new Logger(AttendanceSyncFailureAlertService.name);
  private readonly alertLookbackMinutes = 65;

  constructor(
    @InjectRepository(HikvisionSyncLog)
    private readonly syncLogRepository: Repository<HikvisionSyncLog>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    private readonly notificationsService: NotificationsService,
  ) {}

  async scanRecentFailures(now = new Date()): Promise<void> {
    const since = new Date(
      now.getTime() - this.alertLookbackMinutes * 60 * 1000,
    );
    const failedRuns = await this.syncLogRepository
      .createQueryBuilder('syncLog')
      .where('syncLog.sync_type = :syncType', {
        syncType: HikvisionSyncLogTypeEnum.ATTENDANCE,
      })
      .andWhere('syncLog.direction = :direction', {
        direction: HikvisionSyncLogDirectionEnum.PULL,
      })
      .andWhere('syncLog.status IN (:...statuses)', {
        statuses: [
          HikvisionSyncLogStatusEnum.FAILED,
          HikvisionSyncLogStatusEnum.PARTIAL,
        ],
      })
      .andWhere('syncLog.started_at >= :since', { since })
      .orderBy('syncLog.started_at', 'DESC')
      .take(100)
      .getMany();

    for (const failedRun of failedRuns) {
      await this.alertRun(failedRun);
    }
  }

  async getReadiness(companyId: number) {
    const recipients = await this.findRecipients(companyId);
    return {
      ready: recipients.length > 0,
      recipient_count: recipients.length,
      required_permission: 'access_control_sync:execute',
      delivery_channel: NotificationChannelEnum.IN_APP,
    };
  }

  async sendTestAlert(companyId: number) {
    const recipients = await this.findRecipients(companyId);
    if (!recipients.length) {
      return {
        ready: false,
        recipient_count: 0,
        queued_count: 0,
        failed_count: 0,
      };
    }

    const dayKey = new Date().toISOString().slice(0, 10);
    let queuedCount = 0;
    let failedCount = 0;
    for (const recipient of recipients) {
      try {
        await this.notificationsService.createAndPush({
          company_id: companyId,
          receiver_company_user_id: recipient.id,
          type: NotificationTypeEnum.SYSTEM_ALERT,
          category: NotificationCategoryEnum.SYSTEM,
          priority: NotificationPriorityEnum.MEDIUM,
          title: 'Attendance sync alert test',
          message:
            'This is a controlled test of the attendance sync-failure alert route. No device sync failed.',
          related_module: 'attendance',
          entity_type: 'ATTENDANCE_SYNC_ALERT_TEST',
          entity_id: dayKey,
          action_url: '/dashboard/attendance/device-sync-logs',
          channels: [NotificationChannelEnum.IN_APP],
          dedupe_key: `attendance:sync-alert-test:${companyId}:${dayKey}:${recipient.id}`,
          metadata: { test: true, tested_at: new Date().toISOString() },
        });
        queuedCount += 1;
      } catch (error) {
        failedCount += 1;
        this.logger.error(
          `Failed to queue attendance sync alert test for company ${companyId}, operator ${recipient.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return {
      ready: queuedCount > 0,
      recipient_count: recipients.length,
      queued_count: queuedCount,
      failed_count: failedCount,
    };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async runHourlyScan(): Promise<void> {
    try {
      await this.scanRecentFailures();
    } catch (error) {
      this.logger.error(
        'Failed to scan Hikvision attendance sync failures',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async alertRun(failedRun: HikvisionSyncLog): Promise<void> {
    const recipients = await this.findRecipients(failedRun.companyId);

    if (!recipients.length) {
      this.logger.warn(
        `No active access_control_sync:execute recipient is configured for company ${failedRun.companyId}; sync log ${failedRun.id} remains available in attendance sync history.`,
      );
      return;
    }

    for (const recipient of recipients) {
      try {
        await this.notificationsService.createAndPush({
          company_id: failedRun.companyId,
          receiver_company_user_id: recipient.id,
          type: NotificationTypeEnum.SYSTEM_ALERT,
          category: NotificationCategoryEnum.SYSTEM,
          priority: NotificationPriorityEnum.HIGH,
          title: 'Hikvision attendance sync needs attention',
          message: `Attendance sync ${failedRun.status.toLowerCase()} for device ${failedRun.deviceId ?? 'unknown'}. Review sync history and retry the affected time range after resolving the cause.`,
          related_module: 'attendance',
          entity_type: 'HIKVISION_ATTENDANCE_SYNC',
          entity_id: failedRun.id,
          action_url: '/dashboard/attendance/device-sync-logs',
          channels: [NotificationChannelEnum.IN_APP],
          dedupe_key: `attendance:sync-failure:${failedRun.id}:${recipient.id}`,
          metadata: {
            sync_log_id: failedRun.id,
            device_id: failedRun.deviceId,
            status: failedRun.status,
            started_at: failedRun.startedAt.toISOString(),
          },
        });
      } catch (error) {
        this.logger.error(
          `Failed to notify attendance sync owner for sync log ${failedRun.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }

  private async findRecipients(companyId: number) {
    return this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoin(
        'companyUser.permission_assignments',
        'directPermissionAssignment',
      )
      .leftJoin('directPermissionAssignment.permission', 'directPermission')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :activeStatus', {
        activeStatus: 'active',
      })
      .andWhere(permissionNotBlockedSql('companyUser.id', ':permissionName'))
      .andWhere(
        '(directPermission.name = :permissionName OR rolePermission.name = :permissionName)',
        { permissionName: 'access_control_sync:execute' },
      )
      .distinct(true)
      .getMany();
  }
}
